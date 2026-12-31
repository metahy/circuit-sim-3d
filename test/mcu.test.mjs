import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';

let vite;
let mcuEngine;
let mcuEditor;
let catalog;
let presets;
let projectStorage;
let CircuitMNASolver;

before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null } });
  mcuEngine = await vite.ssrLoadModule('/src/simulator/mcuEngine.ts');
  mcuEditor = await vite.ssrLoadModule('/src/simulator/mcuEditor.ts');
  catalog = await vite.ssrLoadModule('/src/simulator/catalog.ts');
  presets = await vite.ssrLoadModule('/src/simulator/presets.ts');
  projectStorage = await vite.ssrLoadModule('/src/simulator/projectStorage.ts');
  ({ CircuitMNASolver } = await vite.ssrLoadModule('/src/simulator/mnaSolver.ts'));
});

after(async () => {
  await vite?.close();
});

const part = (uid, modelId, props = {}) => ({ uid, modelId, x: 0, z: 0, rotQuarter: 0, ...props });
const pin = (compUid, pinId) => ({ type: 'pin', compUid, pinId });
const connect = (uid, a, p, b, q) => ({ uid, from: pin(a, p), to: pin(b, q), color: 0 });

test('MCU sandbox rejects unsafe identifiers, braceless loops, and preserves valid Flash on compile error', () => {
  const { compileMcuProgram, McuRuntime } = mcuEngine;
  for (const bad of [
    'function loop() { window.location = "x"; }',
    'function loop() { eval("1+1"); }',
    'function loop() { Function("return 1")(); }',
    'function loop() { ({})["constructor"]; }',
    'function loop() { ""["con" + "structor"]; }',
    'function loop() { const s = `${window.alert(1)}`; }',
    'function loop() { Object.getPrototypeOf({}); }',
    'function loop() { const \\u0063onstructor = 1; }',
    'function loop() { fetch("http://example.com"); }',
    'arguments[0].__tick = () => {}; function loop() {}',
    'return { loop: () => {} };',
    'const loop = () => {};',
    'function loop() { while (true) digitalWrite(D0, HIGH); }',
    'function loop() { while (true); }',
    'function loop() { let x = 0; do x++; while (true); }',
    'function helper() { delay(10); } function loop() { helper(); }',
    'function loop() { const fn = () => { delay(10); }; fn(); }'
  ]) {
    assert.equal(compileMcuProgram(bad).ok, false, `must reject: ${bad}`);
  }

  // Unmatched delimiter must report exact offending line even in V8/Chromium
  const badBrace = compileMcuProgram('function setup() {\n  pinMode(D2, OUTPUT);\n');
  assert.equal(badBrace.ok, false);
  assert.equal(badBrace.line, 1);

  // Broken initial firmware in constructor must surface error phase immediately
  const brokenRt = new McuRuntime('function setup( { broken');
  assert.equal(brokenRt.phase, 'error');
  assert.ok(brokenRt.runtimeError);

  const rt = new McuRuntime(`
    function setup() { pinMode(D2, OUTPUT); digitalWrite(D2, HIGH); }
  `);
  const fail = rt.flash('function setup( { broken syntax');
  assert.equal(fail.ok, false);
  // Existing valid firmware must still run untouched after a failed Flash attempt
  rt.step(10, new Float64Array(13), 5, 0);
  assert.equal(rt.pinLevels[2], 1);
});

test('MCU watchdog halts infinite loops cleanly without hanging the host thread', () => {
  const { McuRuntime } = mcuEngine;
  for (const loopCode of [
    'function loop() { let n = 0; while (true) { n++; } }',
    'function loop() { for (;;) { } }',
    'function loop() { do { } while (true); }',
    // Comment between keyword and paren/brace must still be instrumented
    'function loop() { while /* c */ (true) {} }',
    'function loop() { do /* c */ {} while (true); }',
    // User try/catch must NOT suppress watchdog termination
    'function loop() { try { while (true) {} } catch (e) {} delay(10); }',
    // Cross-span paren inside string literal must NEVER skip watchdog injection
    'function loop() { let s = "a"; while (s !== "(") { s = "b"; } }',
    // Regex literal containing parens inside loop condition
    'function loop() { let s = "abc"; while (/^a(b)/.test(s)) { s = "ab"; } }'
  ]) {
    const rt = new McuRuntime(loopCode);
    rt.step(10, new Float64Array(13), 5, 0);
    assert.equal(rt.phase, 'error', `watchdog must catch: ${loopCode}`);
    assert.match(rt.runtimeError ?? '', /看门狗超时/);
  }
});

test('two independent MCU instances run separate programs, communicate over a wire, and round-trip JSON', () => {
  const txCode = `
    function setup() { pinMode(D2, OUTPUT); Serial.println("TX_BOOT"); }
    function loop() {
      digitalWrite(D2, HIGH);
      delay(200);
      digitalWrite(D2, LOW);
      delay(200);
    }
  `;
  const rxCode = `
    function setup() { pinMode(D0, INPUT); pinMode(D3, OUTPUT); }
    function loop() {
      const v = digitalRead(D0);
      digitalWrite(D3, v ? HIGH : LOW);
      delay(20);
    }
  `;
  const components = [
    part('bat', 'bat-2s', { customValue: 5.0 }),
    part('mcu1', 'mcu-dip16', { x: 0, z: 0, mcuCode: txCode, mcuRev: 1 }),
    part('mcu2', 'mcu-dip16', { x: 4, z: 0, mcuCode: rxCode, mcuRev: 2 })
  ];
  const wires = [
    connect('w1', 'bat', 'pos', 'mcu1', 'vcc'),
    connect('w2', 'bat', 'neg', 'mcu1', 'gnd'),
    connect('w3', 'bat', 'pos', 'mcu2', 'vcc'),
    connect('w4', 'bat', 'neg', 'mcu2', 'gnd'),
    connect('w5', 'mcu1', 'd2', 'mcu2', 'd0')
  ];

  // Verify per-instance firmware survives strict export/import
  const exported = projectStorage.serializeProject({ components, wires });
  const parsed = projectStorage.parseAndValidateProject(exported);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.snapshot.components.find((c) => c.uid === 'mcu1').mcuCode, txCode);
  assert.equal(parsed.snapshot.components.find((c) => c.uid === 'mcu2').mcuCode, rxCode);

  const solver = new CircuitMNASolver();
  let frame;
  for (let i = 0; i < 6; i++) frame = solver.step(0.02, true, components, wires);
  assert.equal(frame.components.mcu1.mcu.powerState, 'running');
  assert.equal(frame.components.mcu1.mcu.serialLog[0]?.text, 'TX_BOOT');
  assert.ok(frame.components.mcu1.pinVoltages.d2 > 4.5, 'TX drives D2 HIGH');
  assert.ok(frame.components.mcu2.pinVoltages.d3 > 4.5, 'RX mirrors D0 onto D3 HIGH');

  // Advance past the 200ms delay so TX flips LOW and RX follows LOW
  for (let i = 0; i < 12; i++) frame = solver.step(0.02, true, components, wires);
  assert.ok(frame.components.mcu1.pinVoltages.d2 < 0.5, 'TX flips D2 LOW after 200ms delay');
  assert.ok(frame.components.mcu2.pinVoltages.d3 < 0.5, 'RX mirrors D0 LOW onto D3');
});

test('MCU brown-out reset releases GPIOs below 2.4V and re-runs setup() upon recovery', () => {
  const code = `
    function setup() {
      pinMode(D2, OUTPUT);
      digitalWrite(D2, HIGH);
      Serial.println("BOOT");
    }
    function loop() { delay(100); }
  `;
  const bat = part('bat', 'bat-2s', { customValue: 5.0 });
  const mcu = part('mcu1', 'mcu-dip16', { mcuCode: code, mcuRev: 1 });
  const pullDown = part('r1', 'res-1k', { customValue: 10000 });
  const components = [bat, mcu, pullDown];
  const wires = [
    connect('w1', 'bat', 'pos', 'mcu1', 'vcc'),
    connect('w2', 'bat', 'neg', 'mcu1', 'gnd'),
    connect('w3', 'mcu1', 'd2', 'r1', 'a'),
    connect('w4', 'r1', 'b', 'bat', 'neg')
  ];

  const solver = new CircuitMNASolver();
  let frame;
  for (let i = 0; i < 5; i++) frame = solver.step(0.02, true, components, wires);
  assert.equal(frame.components.mcu1.mcu.powerState, 'running');
  assert.ok(frame.components.mcu1.pinVoltages.d2 > 4.5);
  assert.equal(frame.components.mcu1.mcu.brownoutCount, 0);

  // Sag battery voltage below 2.4V -> BOR triggers and D2 drops to 0V via pull-down resistor
  bat.customValue = 2.0;
  for (let i = 0; i < 3; i++) frame = solver.step(0.02, true, components, wires);
  assert.equal(frame.components.mcu1.mcu.powerState, 'brownout');
  assert.equal(frame.components.mcu1.mcu.brownoutCount, 1);
  assert.ok(frame.components.mcu1.pinVoltages.d2 < 0.2, 'GPIO must release Hi-Z during brown-out');

  // Recover voltage above 2.7V -> chip boots again and re-runs setup()
  bat.customValue = 5.0;
  for (let i = 0; i < 4; i++) frame = solver.step(0.02, true, components, wires);
  assert.equal(frame.components.mcu1.mcu.powerState, 'running');
  assert.ok(frame.components.mcu1.pinVoltages.d2 > 4.5);
  assert.ok(frame.components.mcu1.mcu.serialLog.filter((e) => e.text === 'BOOT').length >= 2);
});

test('MCU burns on 9V overvoltage, reverse polarity, or single-pin short-circuit overcurrent', () => {
  // 1. Overvoltage (9V direct into 5V MCU)
  {
    const components = [part('bat', 'bat-9v'), part('mcu1', 'mcu-dip16')];
    const wires = [connect('w1', 'bat', 'pos', 'mcu1', 'vcc'), connect('w2', 'bat', 'neg', 'mcu1', 'gnd')];
    const solver = new CircuitMNASolver();
    const frame = solver.step(0.02, true, components, wires);
    assert.equal(frame.components.mcu1.health, 'burned');
    assert.match(frame.components.mcu1.burnReason ?? '', /过压/);
  }

  // 2. Reverse polarity
  {
    const components = [part('bat', 'bat-2s', { customValue: 5.0 }), part('mcu1', 'mcu-dip16')];
    const wires = [connect('w1', 'bat', 'pos', 'mcu1', 'gnd'), connect('w2', 'bat', 'neg', 'mcu1', 'vcc')];
    const solver = new CircuitMNASolver();
    const frame = solver.step(0.02, true, components, wires);
    assert.equal(frame.components.mcu1.health, 'burned');
    assert.match(frame.components.mcu1.burnReason ?? '', /反接/);
  }

  // 3. Single-pin short-circuit overcurrent (D2 HIGH directly tied to GND -> ~200mA >> 40mA limit)
  {
    const shortCode = 'function setup() { pinMode(D2, OUTPUT); digitalWrite(D2, HIGH); }';
    const components = [
      part('bat', 'bat-2s', { customValue: 5.0 }),
      part('mcu1', 'mcu-dip16', { mcuCode: shortCode, mcuRev: 1 })
    ];
    const wires = [
      connect('w1', 'bat', 'pos', 'mcu1', 'vcc'),
      connect('w2', 'bat', 'neg', 'mcu1', 'gnd'),
      connect('w3', 'mcu1', 'd2', 'bat', 'neg')
    ];
    const solver = new CircuitMNASolver();
    let frame;
    for (let i = 0; i < 60; i++) frame = solver.step(0.02, true, components, wires);
    assert.equal(frame.components.mcu1.health, 'burned');
    assert.match(frame.components.mcu1.burnReason ?? '', /D2.*过流/);
  }
});

test('preset 8 (MCU blink + potentiometer PWM) runs cleanly and tracks pot adjustment', () => {
  const { components, wires } = presets.SIM_PRESETS.find((p) => p.id === 'mcu-blink-pwm').build();
  const pot = components.find((c) => c.uid === 'pot1');
  const solver = new CircuitMNASolver();
  let frame;
  for (let i = 0; i < 12; i++) frame = solver.step(0.02, true, components, wires);
  assert.equal(frame.components.mcu1.health, 'ok');
  assert.equal(frame.components.mcu1.mcu.powerState, 'running');
  const brightHigh = frame.components.led2.ledBrightness;
  assert.ok(brightHigh > 0.35, 'green LED brightly lit at 85% pot PWM');

  pot.customValue = 20;
  for (let i = 0; i < 6; i++) frame = solver.step(0.02, true, components, wires);
  const brightLow = frame.components.led2.ledBrightness;
  assert.ok(brightLow < brightHigh, 'lowering pot reduces ADC -> PWM -> green LED brightness');

  // Preset 8 also blinks red LED (led1) on D2 every 400ms
  let sawLed1On = false;
  let sawLed1Off = false;
  for (let i = 0; i < 45; i++) {
    frame = solver.step(0.02, true, components, wires);
    if (frame.components.led1.ledBrightness > 0.3) sawLed1On = true;
    else if (frame.components.led1.ledBrightness < 0.05) sawLed1Off = true;
  }
  assert.ok(sawLed1On && sawLed1Off, 'preset 8 red LED must toggle ON and OFF');
});

test('floating multi-channel PWM has zero shoot-through loss and never falsely overheats', () => {
  const code = `
    function setup() {
      analogWrite(D2, 128);
      analogWrite(D3, 128);
      analogWrite(D5, 128);
      analogWrite(D6, 128);
    }
    function loop() { delay(100); }
  `;
  const components = [
    part('bat', 'bat-2s', { customValue: 5.0 }),
    part('mcu1', 'mcu-dip16', { mcuCode: code, mcuRev: 1 })
  ];
  const wires = [
    connect('w1', 'bat', 'pos', 'mcu1', 'vcc'),
    connect('w2', 'bat', 'neg', 'mcu1', 'gnd')
  ];
  const solver = new CircuitMNASolver();
  let frame;
  for (let i = 0; i < 100; i++) frame = solver.step(0.02, true, components, wires);
  assert.equal(frame.components.mcu1.health, 'ok');
  assert.ok(frame.components.mcu1.temperature < 35, `floating PWM must stay cool, got ${frame.components.mcu1.temperature}`);
  assert.ok(frame.components.mcu1.current < 0.015, `floating PWM must draw only core ~8mA, got ${frame.components.mcu1.current}`);
});

test('MCU tone() drives a connected passive piezo buzzer and noTone() silences it', () => {
  const code = `
    function setup() { tone(D4, 440); }
    function loop() {
      delay(120);
      noTone(D4);
      delay(200);
    }
  `;
  const components = [
    part('bat', 'bat-2s', { customValue: 5.0 }),
    part('mcu1', 'mcu-dip16', { mcuCode: code, mcuRev: 1 }),
    part('pz1', 'piezo-pt1245', { x: 4, z: 0 })
  ];
  const wires = [
    connect('w1', 'bat', 'pos', 'mcu1', 'vcc'),
    connect('w2', 'bat', 'neg', 'mcu1', 'gnd'),
    connect('w3', 'mcu1', 'd4', 'pz1', 'pos'),
    connect('w4', 'pz1', 'neg', 'bat', 'neg')
  ];
  const solver = new CircuitMNASolver();
  let frame;
  for (let i = 0; i < 4; i++) frame = solver.step(0.02, true, components, wires);
  assert.equal(frame.components.pz1.buzzerFrequency, 440);
  assert.ok(frame.components.pz1.buzzerLevel > 0.5);

  for (let i = 0; i < 8; i++) frame = solver.step(0.02, true, components, wires);
  assert.equal(frame.components.pz1.buzzerFrequency, undefined);
  assert.equal(frame.components.pz1.buzzerLevel, 0);
});

test('MCU transitions from reset_pin to brownout on voltage sag and returns paused telemetry', () => {
  const bat = part('bat', 'bat-2s', { customValue: 5.0 });
  const mcu = part('mcu1', 'mcu-dip16');
  const components = [bat, mcu];
  const wires = [
    connect('w1', 'bat', 'pos', 'mcu1', 'vcc'),
    connect('w2', 'bat', 'neg', 'mcu1', 'gnd'),
    connect('w3', 'mcu1', 'rst', 'bat', 'neg')
  ];
  const solver = new CircuitMNASolver();
  // Paused step must still return structured MCU telemetry
  const paused = solver.step(0, false, components, wires);
  assert.equal(paused.running, false);
  assert.equal(paused.components.mcu1.mcu?.pins.length, 13);

  let frame = solver.step(0.02, true, components, wires);
  assert.equal(frame.components.mcu1.mcu.powerState, 'reset_pin');

  bat.customValue = 1.8;
  frame = solver.step(0.02, true, components, wires);
  assert.equal(frame.components.mcu1.mcu.powerState, 'brownout');
  assert.equal(frame.components.mcu1.mcu.brownoutCount, 1);

  // Recover voltage and release RST -> boots into running state cleanly
  bat.customValue = 5.0;
  const wiresNoRst = wires.slice(0, 2);
  for (let i = 0; i < 3; i++) frame = solver.step(0.02, true, components, wiresNoRst);
  assert.equal(frame.components.mcu1.mcu.powerState, 'running');
});

test('MCU parser handles valid ASI do-while, postfix ++ division, short-circuit delay(), and Arduino API semantics', () => {
  const { McuRuntime, MCU_TEMPLATES, MCU_PIN_MODE, resolveMcuGpioIndex } = mcuEngine;
  assert.equal(resolveMcuGpioIndex(''), -1);
  assert.equal(resolveMcuGpioIndex('   '), -1);
  assert.equal(resolveMcuGpioIndex('LED_BUILTIN'), 8);

  // All built-in templates must compile and execute cleanly
  for (const tpl of MCU_TEMPLATES) {
    const rt = new McuRuntime(tpl.code);
    rt.step(10, new Float64Array(13), 5, 0);
    assert.notEqual(rt.phase, 'error', `template ${tpl.id} failed: ${rt.runtimeError}`);
  }

  const edgeCode = `
    function setup() {
      let i = 0;
      do { i++; } while (i < 3)
      let x = 4;
      const a = x++ / 2;
      true && delay(10);
      const b = x / 2;
      analogWrite(D0, 200);       // non-PWM pin -> falls back to digital HIGH
      analogWrite(D2, 128);       // PWM pin -> ~0.502 duty
      pinMode(D3, OUTPUT);
      analogWrite(D3, 128);
      pinMode(D3, OUTPUT_OD);     // must clear stale pinPwm
      tone(D4, 0);                // freq <= 0 must be silent (not 31Hz)
      tone(D5, 440, 50);          // timed tone auto-silences after 50ms
      Serial.println(a + ":" + b + ":" + analogRead(0) + ":" + analogRead(D2));
    }
    function loop() { delay(100); }
  `;
  const rt = new McuRuntime(edgeCode);
  const v = new Float64Array(13);
  v[9] = 5.0; // A0 = 5V
  v[2] = 5.0; // D2 = 5V (non-ADC -> must read 0)
  rt.step(0, v, 5, 0);
  rt.step(20, v, 5, 0);
  assert.notEqual(rt.phase, 'error', rt.runtimeError);
  assert.equal(rt.pinPwm[0], -1);
  assert.equal(rt.pinLevels[0], 1);
  assert.ok(rt.pinPwm[2] > 0.45 && rt.pinPwm[2] < 0.55);
  assert.equal(rt.pinModes[3], MCU_PIN_MODE.OUTPUT_OD);
  assert.equal(rt.pinPwm[3], -1);
  assert.equal(rt.pinToneHz[4], 0);
  assert.equal(rt.pinToneHz[5], 440);
  assert.equal(rt.serialLog[0]?.text, '2:2.5:1023:0');
  assert.ok(rt.serialSeq >= 1);

  // Timed tone on D5 expires after 50ms
  rt.step(80, v, 5, 0);
  assert.equal(rt.pinToneHz[5], 0);
});

test('ESD clamp diodes release cleanly without latching and burn on sustained overvoltage injection', () => {
  // 1. Transient overvoltage on D0 via 10k resistor must clamp then release cleanly back to 0.5V (previously latched at 5.53V!)
  const bat = part('bat', 'bat-2s', { customValue: 5.0 });
  const inj = part('inj', 'bat-2s', { customValue: 9.0 });
  const rInj = part('r1', 'res-1k', { customValue: 10000 });
  const mcu = part('mcu1', 'mcu-dip16', { mcuCode: 'function setup() { pinMode(D0, INPUT); }', mcuRev: 1 });
  const components = [bat, inj, rInj, mcu];
  const wires = [
    connect('w1', 'bat', 'pos', 'mcu1', 'vcc'),
    connect('w2', 'bat', 'neg', 'mcu1', 'gnd'),
    connect('w3', 'inj', 'neg', 'bat', 'neg'),
    connect('w4', 'inj', 'pos', 'r1', 'a'),
    connect('w5', 'r1', 'b', 'mcu1', 'd0')
  ];
  const solver = new CircuitMNASolver();
  let frame;
  for (let i = 0; i < 3; i++) frame = solver.step(0.02, true, components, wires);
  assert.ok(frame.components.mcu1.pinVoltages.d0 > 5.5 && frame.components.mcu1.pinVoltages.d0 < 5.7, 'clamped near VCC+0.55V');

  // Drop injector to 0.5V (valid battery customValue >= 0.1V) -> D0 must release back to ~0.5V (never latch at 5.53V!)
  inj.customValue = 0.5;
  for (let i = 0; i < 3; i++) frame = solver.step(0.02, true, components, wires);
  assert.ok(frame.components.mcu1.pinVoltages.d0 < 0.7, `ESD clamp latched ON! got ${frame.components.mcu1.pinVoltages.d0}V`);

  // 2. Direct 9V injection into D0 (> 25mA ESD clamp) must burn the chip
  const directComps = [
    part('bat', 'bat-2s', { customValue: 5.0 }),
    part('inj', 'bat-9v'),
    part('mcu1', 'mcu-dip16', { mcuCode: 'function setup() { pinMode(D0, INPUT); }', mcuRev: 1 })
  ];
  const directWires = [
    connect('w1', 'bat', 'pos', 'mcu1', 'vcc'),
    connect('w2', 'bat', 'neg', 'mcu1', 'gnd'),
    connect('w3', 'inj', 'neg', 'bat', 'neg'),
    connect('w4', 'inj', 'pos', 'mcu1', 'd0')
  ];
  const solver2 = new CircuitMNASolver();
  let f2;
  for (let i = 0; i < 60; i++) f2 = solver2.step(0.02, true, directComps, directWires);
  assert.equal(f2.components.mcu1.health, 'burned');
  assert.match(f2.components.mcu1.burnReason ?? '', /D0.*过压倒灌/);
});

test('MCU high-Z supply avoids POR/BOR runaway, supports INPUT_PULLUP/OUTPUT_OD, loaded PWM KCL, total-I burn, and repair', () => {
  // 1. High-impedance 2.75V supply (100 Ohm series) must not suffer runaway brownouts
  {
    const comps = [
      part('bat', 'bat-2s', { customValue: 2.75 }),
      part('rSup', 'res-1k', { customValue: 100 }),
      part('mcu1', 'mcu-dip16')
    ];
    const ws = [
      connect('w1', 'bat', 'pos', 'rSup', 'a'),
      connect('w2', 'rSup', 'b', 'mcu1', 'vcc'),
      connect('w3', 'bat', 'neg', 'mcu1', 'gnd')
    ];
    const solver = new CircuitMNASolver();
    let f;
    for (let i = 0; i < 3; i++) f = solver.step(0.02, true, comps, ws);
    assert.ok(f.components.mcu1.mcu.brownoutCount <= 15, `runaway BOR oscillation: ${f.components.mcu1.mcu.brownoutCount}`);
  }

  // 2. INPUT_PULLUP + OUTPUT_OD + loaded PWM KCL reflection
  {
    const code = `
      function setup() {
        pinMode(D0, INPUT_PULLUP);
        pinMode(D1, OUTPUT_OD);
        digitalWrite(D1, HIGH);
        analogWrite(D2, 128);
      }
      function loop() { delay(100); }
    `;
    const comps = [
      part('bat', 'bat-2s', { customValue: 5.0 }),
      part('mcu1', 'mcu-dip16', { mcuCode: code, mcuRev: 1 }),
      part('rLoad', 'res-1k', { customValue: 100 }),
      part('rPull', 'res-1k', { customValue: 10000 })
    ];
    const ws = [
      connect('w1', 'bat', 'pos', 'mcu1', 'vcc'),
      connect('w2', 'bat', 'neg', 'mcu1', 'gnd'),
      connect('w3', 'mcu1', 'd2', 'rLoad', 'a'),
      connect('w4', 'rLoad', 'b', 'bat', 'neg'),
      connect('w5', 'bat', 'pos', 'rPull', 'a'),
      connect('w6', 'rPull', 'b', 'mcu1', 'd1')
    ];
    const solver = new CircuitMNASolver();
    let f;
    for (let i = 0; i < 5; i++) f = solver.step(0.02, true, comps, ws);
    assert.ok(f.components.mcu1.pinVoltages.d0 > 4.5, 'INPUT_PULLUP pulls floating D0 HIGH');
    assert.ok(f.components.mcu1.pinVoltages.d1 > 4.5, 'OUTPUT_OD HIGH releases Hi-Z to external pull-up');
    assert.ok(f.components.mcu1.pinVoltages.d2 > 1.8 && f.components.mcu1.pinVoltages.d2 < 2.2, 'loaded PWM ~2.0V');
    assert.ok(f.components.bat.current > 0.025, `battery current must reflect loaded PWM via KCL, got ${f.components.bat.current}`);
  }

  // 3. Total package current burnout (6 pins x ~30mA = 180mA > 150mA while every pin < 40mA) + repairBurnedComponents
  {
    const code = `
      function setup() {
        for (const p of [D0, D1, D2, D3, D4, D5]) {
          pinMode(p, OUTPUT);
          digitalWrite(p, HIGH);
        }
      }
      function loop() { delay(100); }
    `;
    const comps = [
      part('bat', 'bat-2s', { customValue: 5.0 }),
      part('mcu1', 'mcu-dip16', { mcuCode: code, mcuRev: 1 }),
      ...[0, 1, 2, 3, 4, 5].map((i) => part(`r${i}`, 'res-1k', { customValue: 140 }))
    ];
    const ws = [
      connect('wVcc', 'bat', 'pos', 'mcu1', 'vcc'),
      connect('wGnd', 'bat', 'neg', 'mcu1', 'gnd'),
      ...[0, 1, 2, 3, 4, 5].flatMap((i) => [
        connect(`wa${i}`, 'mcu1', `d${i}`, `r${i}`, 'a'),
        connect(`wb${i}`, `r${i}`, 'b', 'bat', 'neg')
      ])
    ];
    const solver = new CircuitMNASolver();
    let f;
    for (let i = 0; i < 160; i++) f = solver.step(0.02, true, comps, ws);
    assert.equal(f.components.mcu1.health, 'burned');
    assert.match(f.components.mcu1.burnReason ?? '', /总电流|功耗/);

    // Repair revives MCU cleanly and flashMcu cold/warm does not double-count resetCount
    solver.repairBurnedComponents();
    const safeCode = 'function setup() { Serial.println("OK"); } function loop() { delay(100); }';
    const compiled = mcuEngine.compileMcuProgram(safeCode);
    assert.equal(compiled.ok, true);
    comps[1].mcuCode = safeCode;
    comps[1].mcuRev = 2;
    solver.flashMcu('mcu1', safeCode, 2, compiled.factory);
    f = solver.step(0.02, true, comps, ws.slice(0, 2));
    assert.equal(f.components.mcu1.health, 'ok');
    assert.equal(f.components.mcu1.mcu.powerState, 'running');
    assert.equal(f.components.mcu1.mcu.serialLog[0]?.text, 'OK');
    solver.clearMcuSerial('mcu1');
    f = solver.step(0, false, comps, ws.slice(0, 2));
    assert.equal(f.components.mcu1.mcu.serialLog.length, 0);
  }

  // 4. Cold flashMcu with precompiled factory must compile once and never double-increment resetCount
  {
    const solver = new CircuitMNASolver();
    const code = 'function setup() {}';
    const compiled = mcuEngine.compileMcuProgram(code);
    assert.equal(compiled.ok, true);
    solver.flashMcu('cold_mcu', code, 1, compiled.factory);
    const comps = [part('cold_mcu', 'mcu-dip16', { mcuCode: code, mcuRev: 1 })];
    const paused = solver.step(0, false, comps, []);
    assert.equal(paused.components.cold_mcu.mcu.resetCount, 0);
  }
});

test('MCU tone() rejects shorted piezos/pins and drives piezos through a series resistor', () => {
  const code = 'function setup() { tone(D4, 440); } function loop() { delay(100); }';
  // 1. Series 220 Ohm resistor between D4 and piezo must still play 440 Hz
  {
    const comps = [
      part('bat', 'bat-2s', { customValue: 5.0 }),
      part('mcu1', 'mcu-dip16', { mcuCode: code, mcuRev: 1 }),
      part('r1', 'res-1k', { customValue: 220 }),
      part('pz1', 'piezo-pt1245')
    ];
    const ws = [
      connect('w1', 'bat', 'pos', 'mcu1', 'vcc'),
      connect('w2', 'bat', 'neg', 'mcu1', 'gnd'),
      connect('w3', 'mcu1', 'd4', 'r1', 'a'),
      connect('w4', 'r1', 'b', 'pz1', 'pos'),
      connect('w5', 'pz1', 'neg', 'bat', 'neg')
    ];
    const solver = new CircuitMNASolver();
    let f;
    for (let i = 0; i < 4; i++) f = solver.step(0.02, true, comps, ws);
    assert.equal(f.components.pz1.buzzerFrequency, 440);
    assert.ok(f.components.pz1.buzzerLevel > 0.5);
  }

  // 2. Wire-shorted piezo must stay silent; rail-shorted tone pin must not trigger unrelated VCC-GND piezo
  {
    const comps = [
      part('bat', 'bat-2s', { customValue: 5.0 }),
      part('mcu1', 'mcu-dip16', { mcuCode: code, mcuRev: 1 }),
      part('pzShort', 'piezo-pt1245'),
      part('pzRail', 'piezo-pt1245')
    ];
    const ws = [
      connect('w1', 'bat', 'pos', 'mcu1', 'vcc'),
      connect('w2', 'bat', 'neg', 'mcu1', 'gnd'),
      connect('w3', 'mcu1', 'd4', 'bat', 'neg'),         // D4 shorted to GND
      connect('w4', 'pzRail', 'pos', 'bat', 'pos'),
      connect('w5', 'pzRail', 'neg', 'bat', 'neg'),
      connect('w6', 'pzShort', 'pos', 'pzShort', 'neg')  // piezo shorted across itself
    ];
    const solver = new CircuitMNASolver();
    let f;
    for (let i = 0; i < 3; i++) f = solver.step(0.02, true, comps, ws);
    assert.equal(f.components.pzShort.buzzerLevel, 0);
    assert.equal(f.components.pzRail.buzzerLevel, 0);
  }
});

test('highlightMcuCode XSS/ReDoS safety, projectStorage sanitization, and DIP-16 silkscreen invariant', () => {
  // 1. XSS escaping & linear time on unclosed block comment
  const xssHtml = mcuEditor.highlightMcuCode('const s = "<img src=x onerror=alert(1)>"; // </script>');
  assert.ok(!xssHtml.includes('<img'), 'must escape raw HTML tags');
  assert.ok(xssHtml.includes('&lt;img'), 'escaped tag must appear safely');
  const t0 = performance.now();
  const redosOut = mcuEditor.highlightMcuCode('/*'.repeat(8000));
  assert.ok(performance.now() - t0 < 200, 'unclosed /* must highlight in linear time');
  assert.ok(redosOut.includes('tok-cm'));

  // 2. projectStorage sanitization: CRLF normalization, empty "" preserved, huge mcuRev clamped, non-MCU stripped
  const emptySnap = {
    components: [part('mcu1', 'mcu-dip16', { mcuCode: '', mcuRev: 3 })],
    wires: []
  };
  const emptyJson = projectStorage.serializeProject(emptySnap);
  const emptyParsed = projectStorage.parseAndValidateProject(emptyJson);
  assert.equal(emptyParsed.ok, true);
  assert.equal(emptyParsed.snapshot.components[0].mcuCode, '');

  const untrustedJson = JSON.stringify({
    schemaVersion: 1,
    components: [
      { uid: 'mcu1', modelId: 'mcu-dip16', x: 0, z: 0, rotQuarter: 0, mcuCode: 'a\r\nb\0c', mcuRev: 1e20 },
      { uid: 'r1', modelId: 'res-1k', x: 2, z: 0, rotQuarter: 0, mcuCode: 'evil', mcuRev: 5 }
    ],
    wires: []
  });
  const parsed = projectStorage.parseAndValidateProject(untrustedJson);
  assert.equal(parsed.ok, true);
  const mcuComp = parsed.snapshot.components.find((c) => c.uid === 'mcu1');
  const resComp = parsed.snapshot.components.find((c) => c.uid === 'r1');
  assert.equal(mcuComp.mcuCode, 'a\nbc');
  assert.ok(Number.isSafeInteger(mcuComp.mcuRev) && mcuComp.mcuRev <= 1_000_000_000);
  assert.equal(resComp.mcuCode, undefined);
  assert.equal(resComp.mcuRev, undefined);

  // 3. Silkscreen labels must match physical DIP-16 pin ordering in catalog
  const spec = catalog.getCatalogItem('mcu-dip16');
  const topIds = [15, 14, 13, 12, 11, 10, 9, 8].map((i) => spec.pins[i].id.toUpperCase());
  const botIds = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => spec.pins[i].id.toUpperCase());
  assert.deepEqual(mcuEngine.MCU_DIP16_SILK_TOP.map((s) => s.replace('~', '')), topIds);
  assert.deepEqual(mcuEngine.MCU_DIP16_SILK_BOT.map((s) => s.replace('~', '')), botIds);
});
