import {
  compileMcuProgram,
  DEFAULT_MCU_CODE,
  formatMcuPowerBadge,
  MCU_DIP16_GPIOS,
  MCU_PIN_MODE,
  MCU_TEMPLATES,
  type McuCompileSuccess
} from './mcuEngine';
import { escapeHtml } from './projectStorage';
import type { McuComponentTelemetry, SimComponentInstance, SimFrameResult } from './types';

export interface McuEditorCallbacks {
  onFlashFirmware: (compUid: string, code: string, precompiled: McuCompileSuccess['factory']) => void;
  onResetMcu: (compUid: string) => void;
  onClearSerial: (compUid: string) => void;
  onRequestRun: () => void;
}

export interface McuEditorController {
  open: (comp: SimComponentInstance, mcuTel?: McuComponentTelemetry, simRunning?: boolean, readOnly?: boolean) => void;
  close: () => void;
  isOpen: () => boolean;
  getActiveUid: () => string | null;
  setReadOnly: (readOnly: boolean) => void;
  syncTelemetry: (components: SimComponentInstance[], simResult: SimFrameResult) => void;
  syncHistory: (components: SimComponentInstance[], simResult: SimFrameResult) => void;
  deleteDraft: (uid: string) => void;
  clearDrafts: () => void;
}

// Linear-time O(N) block comment match (`(?:\*\/|$)`) prevents ReDoS on unclosed `/*`
const TOKEN_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:function|let|const|var|if|else|for|while|do|return|true|false|null|break|continue|Math)\b|\b(?:pinMode|digitalWrite|digitalRead|analogWrite|analogRead|delay|millis|micros|tone|noTone|map|constrain|Serial|println|print)\b|\b(?:INPUT_PULLUP|INPUT|OUTPUT_OD|OUTPUT|HIGH|LOW|LED_BUILTIN|D[0-8]|A[0-3])\b|\b\d+(?:\.\d+)?\b)/g;

const KEYWORDS = new Set([
  'function', 'let', 'const', 'var', 'if', 'else', 'for', 'while', 'do',
  'return', 'true', 'false', 'null', 'break', 'continue', 'Math'
]);
const API_WORDS = new Set([
  'pinMode', 'digitalWrite', 'digitalRead', 'analogWrite', 'analogRead',
  'delay', 'millis', 'micros', 'tone', 'noTone', 'map', 'constrain',
  'Serial', 'println', 'print'
]);
const HW_CONSTS = new Set([
  'INPUT', 'INPUT_PULLUP', 'OUTPUT', 'OUTPUT_OD', 'HIGH', 'LOW', 'LED_BUILTIN',
  ...MCU_DIP16_GPIOS.map((g) => g.label)
]);

/** Single-pass XSS-safe syntax highlighter for Arduino-style JS firmware. */
export function highlightMcuCode(src: string): string {
  let html = '';
  let last = 0;
  TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TOKEN_RE.exec(src)) !== null) {
    if (m.index > last) html += escapeHtml(src.slice(last, m.index));
    const tok = m[0];
    let cls = '';
    if (tok.startsWith('//') || tok.startsWith('/*')) cls = 'tok-cm';
    else if (tok[0] === '"' || tok[0] === "'" || tok[0] === '`') cls = 'tok-str';
    else if (KEYWORDS.has(tok)) cls = 'tok-kw';
    else if (API_WORDS.has(tok)) cls = 'tok-api';
    else if (HW_CONSTS.has(tok)) cls = 'tok-hw';
    else cls = 'tok-num';
    html += `<span class="${cls}">${escapeHtml(tok)}</span>`;
    last = m.index + tok.length;
  }
  if (last < src.length) html += escapeHtml(src.slice(last));
  if (src.endsWith('\n') || src.length === 0) html += ' ';
  return html;
}

function pinModeBadge(mode: number, pwm: number): string {
  if (mode === MCU_PIN_MODE.OUTPUT && pwm >= 0) return `PWM ${Math.round(pwm * 100)}%`;
  if (mode === MCU_PIN_MODE.OUTPUT) return 'OUT';
  if (mode === MCU_PIN_MODE.OUTPUT_OD) return 'OD';
  if (mode === MCU_PIN_MODE.INPUT_PULLUP) return 'IN_PU';
  return 'IN';
}

export function createMcuEditorDrawer(
  host: HTMLElement,
  cb: McuEditorCallbacks
): McuEditorController {
  // Stores ONLY dirty (unsaved) drafts; clean flashed entries are deleted so Undo/Redo stays exact
  const drafts = new Map<string, string>();
  const viewportWrap = host.parentElement;
  let activeUid: string | null = null;
  let flashedCode = '';
  let readOnlyMode = false;
  let compileErr: { msg: string; line?: number } | null = null;
  let runtimeErr: string | null = null;
  let activeTab: 'pins' | 'serial' = 'pins';
  let flashTimer: number | null = null;
  let previousFocusEl: HTMLElement | null = null;
  let serialAutoScroll = true;
  let lastLineCount = -1;
  let lastErrLine: number | null = null;
  let lastPinsHtml = '';
  let lastSerialSeq = -1;
  let lastStatusKey = '';
  let lastErrorText = '';

  host.className = 'mcu-drawer hidden';
  host.innerHTML = `
    <div id="mcu-ed-resizer" class="mcu-resizer" role="separator" aria-orientation="horizontal" aria-label="调节代码编辑器高度" title="上下拖动调节编辑器高度"></div>
    <div class="mcu-drawer-head">
      <div class="mcu-drawer-title">
        <span class="mcu-chip-tag">MCU-16</span>
        <b id="mcu-ed-uid"></b>
        <span id="mcu-ed-status" class="mcu-pill off">⏸ 仿真已暂停</span>
        <span id="mcu-ed-ro" class="mcu-pill warn hidden">🔒 只读查看</span>
        <span id="mcu-ed-dirty" class="mcu-dirty hidden">● 未烧录改动</span>
      </div>
      <div class="mcu-drawer-actions">
        <button id="mcu-ed-run" type="button" class="tb-btn run-btn hidden" title="启动电路仿真为单片机上电">▶ 立即通电运行</button>
        <select id="mcu-ed-tpl" class="tb-select mcu-tpl-select" aria-label="选择内置示例模板" title="载入内置示例模板到编辑器">
          <option value="">📋 载入范例...</option>
          ${MCU_TEMPLATES.map((t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.name)}</option>`).join('')}
        </select>
        <button id="mcu-ed-flash" type="button" class="tb-btn run-btn" title="编译并在线烧录 (Ctrl+Enter)">⚡ 编译并烧录</button>
        <button id="mcu-ed-reset" type="button" class="tb-btn" title="复位单片机（从 setup 重新执行）">↻ 复位</button>
        <button id="mcu-ed-close" type="button" class="tb-btn" aria-label="关闭代码编辑器" title="关闭代码编辑器 (Esc)">✕</button>
      </div>
    </div>
    <div id="mcu-ed-progress" class="mcu-progress hidden"><div class="mcu-progress-bar"></div></div>
    <div id="mcu-ed-error" class="mcu-error-bar hidden" role="alert"></div>
    <div class="mcu-code-shell">
      <div id="mcu-ed-gutter" class="mcu-gutter" aria-hidden="true"><div>1</div></div>
      <div class="mcu-code-stage">
        <pre id="mcu-ed-highlight" class="mcu-highlight" aria-hidden="true"><code></code></pre>
        <textarea id="mcu-ed-textarea" class="mcu-textarea" wrap="off" spellcheck="false" autocomplete="off" autocapitalize="off" aria-label="MCU 固件代码编辑器"></textarea>
      </div>
    </div>
    <div class="mcu-monitor">
      <div class="mcu-mon-tabs" role="tablist">
        <button data-mcu-tab="pins" type="button" role="tab" aria-selected="true" class="mcu-tab active">🔌 引脚电平与电流</button>
        <button data-mcu-tab="serial" type="button" role="tab" aria-selected="false" class="mcu-tab">📟 串口监视器 <span id="mcu-ser-cnt" class="mcu-cnt">0</span></button>
        <span class="mcu-mon-hint">API: pinMode · digitalWrite/Read · analogWrite/Read · tone · delay · millis · Serial.println</span>
        <button id="mcu-ser-clear" type="button" class="tb-btn mcu-ser-clear hidden">清空</button>
      </div>
      <div id="mcu-mon-pins" class="mcu-mon-pins"></div>
      <div id="mcu-mon-serial" class="mcu-mon-serial hidden"></div>
    </div>
  `;

  const resizerEl = host.querySelector('#mcu-ed-resizer') as HTMLElement;
  const uidEl = host.querySelector('#mcu-ed-uid') as HTMLElement;
  const statusEl = host.querySelector('#mcu-ed-status') as HTMLElement;
  const roEl = host.querySelector('#mcu-ed-ro') as HTMLElement;
  const dirtyEl = host.querySelector('#mcu-ed-dirty') as HTMLElement;
  const btnRunQuick = host.querySelector('#mcu-ed-run') as HTMLButtonElement;
  const tplSelect = host.querySelector('#mcu-ed-tpl') as HTMLSelectElement;
  const btnFlash = host.querySelector('#mcu-ed-flash') as HTMLButtonElement;
  const btnReset = host.querySelector('#mcu-ed-reset') as HTMLButtonElement;
  const btnClose = host.querySelector('#mcu-ed-close') as HTMLButtonElement;
  const progressEl = host.querySelector('#mcu-ed-progress') as HTMLElement;
  const errorEl = host.querySelector('#mcu-ed-error') as HTMLElement;
  const gutterEl = host.querySelector('#mcu-ed-gutter') as HTMLElement;
  const highlightPre = host.querySelector('#mcu-ed-highlight') as HTMLElement;
  const highlightCode = highlightPre.querySelector('code') as HTMLElement;
  const textarea = host.querySelector('#mcu-ed-textarea') as HTMLTextAreaElement;
  const pinsPane = host.querySelector('#mcu-mon-pins') as HTMLElement;
  const serialPane = host.querySelector('#mcu-mon-serial') as HTMLElement;
  const serialCntEl = host.querySelector('#mcu-ser-cnt') as HTMLElement;
  const btnClearSer = host.querySelector('#mcu-ser-clear') as HTMLButtonElement;

  const resetFlashUi = () => {
    if (flashTimer !== null) {
      window.clearTimeout(flashTimer);
      flashTimer = null;
    }
    progressEl.classList.add('hidden');
    btnFlash.disabled = false;
    btnFlash.textContent = '⚡ 编译并烧录';
  };

  const syncScroll = () => {
    highlightPre.scrollTop = textarea.scrollTop;
    highlightPre.scrollLeft = textarea.scrollLeft;
    gutterEl.scrollTop = textarea.scrollTop;
  };

  const renderGutter = (force = false) => {
    const count = Math.max(1, textarea.value.split('\n').length);
    const errLn = compileErr?.line ?? null;
    if (!force && count === lastLineCount && errLn === lastErrLine) return;
    lastLineCount = count;
    lastErrLine = errLn;
    let html = '';
    for (let i = 1; i <= count; i++) {
      html += errLn === i ? `<div class="err-ln">${i}</div>` : `<div>${i}</div>`;
    }
    gutterEl.innerHTML = html;
  };

  const updateErrorBar = () => {
    const line = compileErr?.line ?? null;
    const text = compileErr
      ? (line ? `第 ${line} 行 · ${compileErr.msg}` : compileErr.msg)
      : runtimeErr
        ? `运行错误：${runtimeErr}`
        : '';
    if (text !== lastErrorText) {
      lastErrorText = text;
      errorEl.textContent = text;
      errorEl.classList.toggle('hidden', text.length === 0);
    }
    renderGutter(false);
  };

  const updateDirtyIndicators = () => {
    const dirty = !readOnlyMode && textarea.value !== flashedCode;
    dirtyEl.classList.toggle('hidden', !dirty);
    btnRunQuick.textContent = dirty ? '▶ 通电运行（未烧录改动）' : '▶ 立即通电运行';
  };

  const scrollToLine = (line: number) => {
    const lineHeight = parseFloat(getComputedStyle(textarea).lineHeight) || 20;
    const targetTop = Math.max(0, (line - 3) * lineHeight);
    textarea.scrollTop = targetTop;
    syncScroll();
  };

  const syncHighlight = () => {
    highlightCode.innerHTML = highlightMcuCode(textarea.value);
    renderGutter();
    updateDirtyIndicators();
    if (activeUid && !readOnlyMode) {
      if (textarea.value === flashedCode) drafts.delete(activeUid);
      else drafts.set(activeUid, textarea.value);
    }
    syncScroll();
  };

  const applyReadOnly = (ro: boolean) => {
    readOnlyMode = ro;
    textarea.readOnly = ro;
    roEl.classList.toggle('hidden', !ro);
    tplSelect.disabled = ro;
    btnFlash.classList.toggle('hidden', ro);
    btnReset.classList.toggle('hidden', ro);
    updateDirtyIndicators();
  };

  /** Edit textarea range while preserving native browser Ctrl+Z undo history where supported. */
  const replaceTextareaRange = (
    from: number,
    to: number,
    replacement: string,
    selStart: number,
    selEnd: number
  ) => {
    textarea.focus();
    textarea.setSelectionRange(from, to);
    let usedExec = false;
    try {
      usedExec = document.execCommand('insertText', false, replacement);
    } catch {
      usedExec = false;
    }
    if (!usedExec) {
      textarea.setRangeText(replacement, from, to, 'end');
    }
    textarea.setSelectionRange(selStart, selEnd);
    if (compileErr || runtimeErr) {
      compileErr = null;
      runtimeErr = null;
      updateErrorBar();
    }
    syncHighlight();
  };

  const performFlash = () => {
    if (!activeUid || readOnlyMode) return;
    const code = textarea.value;
    const check = compileMcuProgram(code);
    if (!check.ok) {
      compileErr = { msg: check.error, line: check.line };
      updateErrorBar();
      if (check.line) scrollToLine(check.line);
      return;
    }
    compileErr = null;
    runtimeErr = null;
    updateErrorBar();
    flashedCode = code;
    drafts.delete(activeUid);
    updateDirtyIndicators();

    progressEl.classList.remove('hidden');
    const bar = progressEl.firstElementChild as HTMLElement;
    bar.style.transition = 'none';
    bar.style.width = '8%';
    void bar.offsetWidth;
    bar.style.transition = 'width 0.30s ease-out';
    bar.style.width = '100%';
    btnFlash.disabled = true;
    btnFlash.textContent = '⚡ 烧录中...';

    const targetUid = activeUid;
    if (flashTimer !== null) window.clearTimeout(flashTimer);
    cb.onFlashFirmware(targetUid, code, check.factory);
    flashTimer = window.setTimeout(() => {
      resetFlashUi();
      // Return focus to editor so pressing Backspace/Tab after mouse-clicking Flash never fires global shortcuts
      if (activeUid === targetUid && !readOnlyMode && !host.classList.contains('hidden')) {
        textarea.focus();
      }
    }, 340);
  };

  // Drag top resizer handle to adjust drawer height smoothly with pointer capture & blur safety
  resizerEl.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 || !ev.isPrimary) return;
    ev.preventDefault();
    const pointerId = ev.pointerId;
    try {
      resizerEl.setPointerCapture(pointerId);
    } catch {
      // Ignore in synthetic/non-capturing environments
    }
    const startY = ev.clientY;
    const startH = host.getBoundingClientRect().height;
    const maxH = Math.max(280, Math.floor(window.innerHeight * 0.72));
    const listeners = new AbortController();
    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      const nextH = Math.max(220, Math.min(maxH, Math.round(startH + (startY - e.clientY))));
      host.style.height = `${nextH}px`;
      syncScroll();
    };
    const onUp = (e?: Event) => {
      if (e instanceof PointerEvent && e.pointerId !== pointerId) return;
      try {
        if (resizerEl.hasPointerCapture(pointerId)) resizerEl.releasePointerCapture(pointerId);
      } catch {
        // Ignore
      }
      listeners.abort();
    };
    window.addEventListener('pointermove', onMove, { signal: listeners.signal });
    window.addEventListener('pointerup', onUp, { signal: listeners.signal });
    window.addEventListener('pointercancel', onUp, { signal: listeners.signal });
    window.addEventListener('blur', onUp, { signal: listeners.signal });
    resizerEl.addEventListener('lostpointercapture', onUp, { signal: listeners.signal });
  });

  // Handle Ctrl/Cmd+Enter and Escape anywhere inside the drawer (including template <select> & buttons)
  host.addEventListener('keydown', (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
      ev.preventDefault();
      performFlash();
      return;
    }
    if (ev.key === 'Escape') {
      ev.preventDefault();
      close();
    }
  });

  textarea.addEventListener('input', () => {
    if (compileErr || runtimeErr) {
      compileErr = null;
      runtimeErr = null;
      updateErrorBar();
    }
    syncHighlight();
  });
  textarea.addEventListener('scroll', syncScroll);
  textarea.addEventListener('keydown', (ev) => {
    if (ev.key === 'Tab' && !readOnlyMode) {
      ev.preventDefault();
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const val = textarea.value;
      const multiLine = start !== end && val.slice(start, end).includes('\n');

      if (!ev.shiftKey && !multiLine && start === end) {
        replaceTextareaRange(start, end, '  ', start + 2, start + 2);
        return;
      }

      // Line-block indent / outdent (preserves multi-line selections and native undo)
      const blockStart = val.lastIndexOf('\n', start - 1) + 1;
      const effectiveEnd = end > start && val[end - 1] === '\n' ? end - 1 : end;
      const nextNl = val.indexOf('\n', effectiveEnd);
      const blockEnd = nextNl === -1 ? val.length : nextNl;
      const block = val.slice(blockStart, blockEnd);
      const lines = block.split('\n');

      if (!ev.shiftKey) {
        const indented = lines.map((ln) => '  ' + ln).join('\n');
        const nextStart = start + 2;
        const nextEnd = end + lines.length * 2;
        replaceTextareaRange(blockStart, blockEnd, indented, nextStart, nextEnd);
      } else {
        let firstRemoved = 0;
        let totalRemoved = 0;
        const outdented = lines
          .map((ln, idx) => {
            let rm = 0;
            if (ln.startsWith('  ')) rm = 2;
            else if (ln.startsWith(' ') || ln.startsWith('\t')) rm = 1;
            if (idx === 0) firstRemoved = rm;
            totalRemoved += rm;
            return ln.slice(rm);
          })
          .join('\n');
        if (totalRemoved > 0) {
          const nextStart = Math.max(blockStart, start - firstRemoved);
          const nextEnd = Math.max(nextStart, end - totalRemoved);
          replaceTextareaRange(blockStart, blockEnd, outdented, nextStart, nextEnd);
        }
      }
    }
  });

  tplSelect.addEventListener('change', () => {
    if (readOnlyMode) {
      tplSelect.value = '';
      return;
    }
    const tpl = MCU_TEMPLATES.find((t) => t.id === tplSelect.value);
    tplSelect.value = '';
    if (!tpl) return;
    textarea.value = tpl.code;
    textarea.scrollTop = 0;
    textarea.scrollLeft = 0;
    compileErr = null;
    runtimeErr = null;
    updateErrorBar();
    syncHighlight();
    textarea.focus();
  });

  btnRunQuick.addEventListener('click', () => cb.onRequestRun());
  btnFlash.addEventListener('click', performFlash);
  btnReset.addEventListener('click', () => {
    if (!activeUid || readOnlyMode || btnReset.disabled) return;
    runtimeErr = null;
    updateErrorBar();
    cb.onResetMcu(activeUid);
  });
  btnClose.addEventListener('click', () => close());
  btnClearSer.addEventListener('click', () => {
    if (activeUid) cb.onClearSerial(activeUid);
  });

  serialPane.addEventListener('scroll', () => {
    if (activeTab === 'serial') {
      serialAutoScroll = serialPane.scrollHeight - serialPane.scrollTop - serialPane.clientHeight < 28;
    }
  });

  host.querySelectorAll<HTMLButtonElement>('[data-mcu-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.mcuTab === 'serial' ? 'serial' : 'pins';
      host.querySelectorAll<HTMLButtonElement>('[data-mcu-tab]').forEach((b) => {
        const isActive = b.dataset.mcuTab === activeTab;
        b.classList.toggle('active', isActive);
        b.setAttribute('aria-selected', isActive ? 'true' : 'false');
      });
      pinsPane.classList.toggle('hidden', activeTab !== 'pins');
      serialPane.classList.toggle('hidden', activeTab !== 'serial');
      btnClearSer.classList.toggle('hidden', activeTab !== 'serial');
      if (activeTab === 'serial' && serialAutoScroll) {
        serialPane.scrollTop = serialPane.scrollHeight;
      }
    });
  });

  const renderMonitor = (mcu: McuComponentTelemetry | undefined, simRunning: boolean) => {
    const badge = formatMcuPowerBadge(mcu, simRunning);
    const burned = mcu?.powerState === 'burned';
    const statusKey = `${badge.cls}:${badge.text}:${mcu?.brownoutCount ?? 0}:${simRunning}:${burned}`;
    if (statusKey !== lastStatusKey) {
      lastStatusKey = statusKey;
      statusEl.className = `mcu-pill ${badge.cls}`;
      statusEl.textContent =
        simRunning && mcu && mcu.brownoutCount > 0
          ? `${badge.text} · 欠压×${mcu.brownoutCount}`
          : badge.text;
      btnRunQuick.classList.toggle('hidden', simRunning);
      btnReset.disabled = burned;
    }

    // Sync runtime error banner cleanly (clears automatically when reset/recovered!)
    const nextRuntimeErr = mcu?.runtimeError ?? null;
    if (nextRuntimeErr !== runtimeErr) {
      runtimeErr = nextRuntimeErr;
      updateErrorBar();
    }

    if (mcu) {
      const pinsHtml = mcu.pins
        .map((p) => {
          const absMa = Math.abs(p.current) * 1000;
          const hot = absMa > 35;
          const activeHigh = simRunning && p.voltage >= Math.max(1.2, mcu.supplyV * 0.5);
          return `<div class="mcu-pin-chip ${hot ? 'hot' : activeHigh ? 'hi' : ''}">
            <b>${p.label}</b>
            <span class="mcu-pin-mode">${pinModeBadge(p.mode, p.pwm)}</span>
            <span>${p.voltage.toFixed(1)}V</span>
            <span class="mcu-pin-i">${absMa >= 0.5 ? `${absMa.toFixed(0)}mA` : '0mA'}</span>
          </div>`;
        })
        .join('');
      if (pinsHtml !== lastPinsHtml) {
        lastPinsHtml = pinsHtml;
        pinsPane.innerHTML = pinsHtml;
      }

      const log = mcu.serialLog;
      serialCntEl.textContent = String(log.length);
      if (mcu.serialSeq !== lastSerialSeq) {
        lastSerialSeq = mcu.serialSeq;
        const shouldScrollBottom =
          activeTab === 'serial'
            ? serialPane.scrollHeight - serialPane.scrollTop - serialPane.clientHeight < 28
            : serialAutoScroll;
        if (log.length === 0) {
          serialPane.innerHTML = '<div class="mcu-ser-empty">暂无串口输出（在代码中使用 Serial.println("...") 打印日志）</div>';
        } else {
          serialPane.innerHTML = log
            .map((e) => `<div class="mcu-ser-line"><span class="mcu-ser-t">[${(e.timeMs / 1000).toFixed(2)}s]</span> ${escapeHtml(e.text)}</div>`)
            .join('');
          if (shouldScrollBottom) {
            serialAutoScroll = true;
            if (activeTab === 'serial') serialPane.scrollTop = serialPane.scrollHeight;
          }
        }
      }
    }
  };

  const open = (
    comp: SimComponentInstance,
    mcuTel?: McuComponentTelemetry,
    simRunning = false,
    readOnly = false
  ) => {
    const wasClosed = activeUid === null || host.classList.contains('hidden');
    if (wasClosed) {
      previousFocusEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    const switching = activeUid !== comp.uid;
    if (switching) resetFlashUi();
    activeUid = comp.uid;
    flashedCode = comp.mcuCode ?? DEFAULT_MCU_CODE;
    const draft = readOnly ? flashedCode : (drafts.get(comp.uid) ?? flashedCode);
    uidEl.textContent = comp.uid;
    textarea.value = draft;
    if (switching) {
      textarea.scrollTop = 0;
      textarea.scrollLeft = 0;
      compileErr = null;
      serialAutoScroll = true;
    }
    runtimeErr = mcuTel?.runtimeError ?? null;
    lastPinsHtml = '';
    lastSerialSeq = -1;
    lastStatusKey = '';
    applyReadOnly(readOnly);
    updateErrorBar();
    syncHighlight();
    renderMonitor(mcuTel, simRunning);
    host.classList.remove('hidden');
    viewportWrap?.classList.add('mcu-drawer-open');
    if (!readOnly) textarea.focus();
  };

  const close = () => {
    resetFlashUi();
    activeUid = null;
    host.classList.add('hidden');
    viewportWrap?.classList.remove('mcu-drawer-open');
    if (previousFocusEl && previousFocusEl.isConnected && !host.contains(previousFocusEl)) {
      previousFocusEl.focus();
    }
    previousFocusEl = null;
  };

  return {
    open,
    close,
    isOpen: () => activeUid !== null && !host.classList.contains('hidden'),
    getActiveUid: () => activeUid,
    setReadOnly: (ro) => {
      applyReadOnly(ro);
      if (activeUid) {
        textarea.value = ro ? flashedCode : (drafts.get(activeUid) ?? flashedCode);
        syncHighlight();
      }
    },
    syncTelemetry: (components, simResult) => {
      if (!activeUid) return;
      const comp = components.find((c) => c.uid === activeUid);
      if (!comp) {
        close();
        return;
      }
      flashedCode = comp.mcuCode ?? DEFAULT_MCU_CODE;
      updateDirtyIndicators();
      renderMonitor(simResult.components[activeUid]?.mcu, simResult.running);
    },
    syncHistory: (components, simResult) => {
      // Prune drafts for deleted MCUs; only replace active editor when this MCU's flashed code actually changed
      const alive = new Map(components.map((c) => [c.uid, c]));
      drafts.forEach((_, uid) => {
        if (!alive.has(uid)) drafts.delete(uid);
      });
      if (!activeUid) return;
      const comp = alive.get(activeUid);
      if (!comp) {
        close();
        return;
      }
      const prevFlashed = flashedCode;
      const nextCode = comp.mcuCode ?? DEFAULT_MCU_CODE;
      flashedCode = nextCode;
      if (nextCode !== prevFlashed) {
        drafts.delete(activeUid);
        textarea.value = nextCode;
        compileErr = null;
      } else if (readOnlyMode) {
        textarea.value = nextCode;
      }
      runtimeErr = simResult.components[activeUid]?.mcu?.runtimeError ?? null;
      updateErrorBar();
      syncHighlight();
      renderMonitor(simResult.components[activeUid]?.mcu, simResult.running);
    },
    deleteDraft: (uid) => {
      drafts.delete(uid);
      if (activeUid === uid) close();
    },
    clearDrafts: () => {
      drafts.clear();
      close();
    }
  };
}
