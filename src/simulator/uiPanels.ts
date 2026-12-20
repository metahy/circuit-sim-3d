import { CATEGORY_META, DOMAIN_META, getCatalogItem, LAYER_HEIGHT, PART_CATALOG, WIRE_PALETTE_ITEMS } from './catalog';
import { InspectTraceResult } from './circuitTrace';
import { getGearTeeth, MAX_GEAR_TEETH, MIN_GEAR_TEETH } from './drivetrain';
import {
  SimComponentInstance,
  SimFrameResult,
  SimWireInstance,
  WireEndpoint,
  WirePaletteItem
} from './types';

const collapsedCategoryKeys = new Set<string>();

export function formatCurrent(amps: number): string {
  const abs = Math.abs(amps);
  if (abs < 0.0005) return '0.0 mA';
  if (abs < 1) return `${(amps * 1000).toFixed(1)} mA`;
  return `${amps.toFixed(2)} A`;
}

export interface PaletteCallbacks {
  onPickWire: (wire: WirePaletteItem) => void;
  onDragStartPart: (modelId: string, e: DragEvent) => void;
  onDragEndPart: () => void;
  onQuickPlacePart: (modelId: string) => void;
}

export function renderPalettePanel(
  paletteList: HTMLElement,
  filterText: string,
  activeWiringColor: number | null,
  cb: PaletteCallbacks
) {
  const q = filterText.trim().toLowerCase();
  paletteList.innerHTML = '';

  const buildCollapsibleCategory = (
    key: string,
    icon: string,
    label: string,
    count: number,
    buildItems: (wrap: HTMLElement) => void
  ): HTMLElement => {
    const isCollapsed = !q && collapsedCategoryKeys.has(key);
    const section = document.createElement('div');
    section.className = 'pal-cat-block';

    const header = document.createElement('button');
    header.type = 'button';
    header.className = `pal-cat-title pal-cat-toggle${isCollapsed ? ' is-collapsed' : ''}`;
    header.innerHTML = `
      <span class="pal-cat-left">
        <span class="pal-chevron">${isCollapsed ? '▸' : '▾'}</span>
        <span>${icon} ${label}</span>
      </span>
      <span class="pal-cat-count">${count}</span>
    `;
    const wrap = document.createElement('div');
    wrap.className = `pal-items${isCollapsed ? ' collapsed' : ''}`;
    buildItems(wrap);

    header.addEventListener('click', () => {
      const nextCollapsed = !collapsedCategoryKeys.has(key);
      if (nextCollapsed) collapsedCategoryKeys.add(key);
      else collapsedCategoryKeys.delete(key);
      header.classList.toggle('is-collapsed', nextCollapsed);
      const chev = header.querySelector('.pal-chevron');
      if (chev) chev.textContent = nextCollapsed ? '▸' : '▾';
      wrap.classList.toggle('collapsed', nextCollapsed);
    });

    section.appendChild(header);
    section.appendChild(wrap);
    return section;
  };

  for (const domain of DOMAIN_META) {
    const domainSections: HTMLElement[] = [];

    // Circuit domain includes 🔌 杜邦导线 right at the top
    if (domain.id === 'circuit') {
      const wireMatches = WIRE_PALETTE_ITEMS.filter(
        (w) =>
          !q ||
          '导线'.includes(q) ||
          '杜邦'.includes(q) ||
          w.name.toLowerCase().includes(q) ||
          w.badge.toLowerCase().includes(q)
      );
      if (wireMatches.length > 0) {
        domainSections.push(
          buildCollapsibleCategory('wires', '🔌', '杜邦导线', wireMatches.length, (wWrap) => {
            for (const w of wireMatches) {
              const card = document.createElement('div');
              const isSelected = activeWiringColor !== null && activeWiringColor === w.color;
              card.className = `pal-item pal-wire-item${isSelected ? ' wire-active' : ''}`;
              card.title = `点击选用 ${w.name}，然后在工作台上依次点击起点与终点连续连线（Esc/右键/点空白退出）`;
              card.innerHTML = `
                <span class="pal-wire-left">
                  <span class="pal-wire-dot" style="background:${w.css}"></span>
                  <span class="pal-name">${w.name}</span>
                </span>
                <span class="pal-badge">${w.badge}</span>
              `;
              card.addEventListener('click', () => cb.onPickWire(w));
              wWrap.appendChild(card);
            }
          })
        );
      }
    }

    for (const cat of CATEGORY_META.filter((c) => c.domain === domain.id)) {
      const items = PART_CATALOG.filter(
        (item) =>
          item.category === cat.id &&
          (!q ||
            item.name.toLowerCase().includes(q) ||
            item.shortName.toLowerCase().includes(q) ||
            item.specBadge.toLowerCase().includes(q) ||
            item.description.toLowerCase().includes(q))
      );
      if (items.length === 0) continue;

      domainSections.push(
        buildCollapsibleCategory(`cat:${cat.id}`, cat.icon, cat.label, items.length, (wrap) => {
          for (const item of items) {
            const card = document.createElement('div');
            card.className = 'pal-item';
            card.draggable = true;
            card.title = item.description;
            card.innerHTML = `
              <span class="pal-name">${item.shortName}</span>
              <span class="pal-badge">${item.specBadge}</span>
            `;
            card.addEventListener('dragstart', (e) => cb.onDragStartPart(item.modelId, e));
            card.addEventListener('dragend', () => cb.onDragEndPart());
            card.addEventListener('click', () => cb.onQuickPlacePart(item.modelId));
            wrap.appendChild(card);
          }
        })
      );
    }

    if (domainSections.length === 0) continue;
    const domainHead = document.createElement('div');
    domainHead.className = `pal-domain-header domain-${domain.id}`;
    domainHead.innerHTML = `<span>${domain.icon} ${domain.label}</span>`;
    paletteList.appendChild(domainHead);
    domainSections.forEach((sec) => paletteList.appendChild(sec));
  }
}

export interface InspectorCallbacks {
  getPluggedHoles: (comp: SimComponentInstance) => { pinId: string; holeId: string | null }[];
  onToggleSwitch: (comp: SimComponentInstance) => void;
  onToggleStall: (comp: SimComponentInstance) => void;
  onChangeCustomValue: (comp: SimComponentInstance, value: number) => void;
  onChangeElevation: (comp: SimComponentInstance, targetY: number) => void;
  onRotateSelected: (comp: SimComponentInstance) => void;
  onDeleteSelected: () => void;
  onChangeWireTraceMode?: (mode: 'single' | 'net') => void;
  onFocusComp?: (compUid: string) => void;
  onFocusWire?: (wireUid: string) => void;
}

export function renderInspectorPanel(
  inspEmpty: HTMLElement,
  inspContent: HTMLElement,
  opts: {
    isReadOnlyView: boolean;
    selectedCompUid: string | null;
    selectedWireUid: string | null;
    wireTraceMode?: 'single' | 'net';
    inspectTrace?: InspectTraceResult | null;
    components: SimComponentInstance[];
    wires: SimWireInstance[];
    simResult: SimFrameResult;
  },
  cb: InspectorCallbacks
) {
  const {
    isReadOnlyView,
    selectedCompUid,
    selectedWireUid,
    wireTraceMode = 'single',
    inspectTrace = null,
    components,
    wires,
    simResult
  } = opts;

  if (!selectedCompUid && !selectedWireUid) {
    inspEmpty.classList.remove('hidden');
    inspContent.classList.add('hidden');
    return;
  }
  inspEmpty.classList.add('hidden');
  inspContent.classList.remove('hidden');

  if (selectedWireUid) {
    const wire = wires.find((w) => w.uid === selectedWireUid);
    if (!wire) {
      inspEmpty.classList.remove('hidden');
      inspContent.classList.add('hidden');
      return;
    }
    const wt = simResult.wires[wire.uid];
    const wHealth = wt?.health ?? 'ok';
    const wHealthLabel = wHealth === 'burned' ? '💥 已熔断' : wHealth === 'hot' ? '🔥 导线发烫' : '✓ 正常导通';
    const fmtEp = (ep: WireEndpoint) => {
      if (ep.type === 'hole') return `面包板孔 ${ep.holeId}`;
      const c = components.find((x) => x.uid === ep.compUid);
      const spec = c ? getCatalogItem(c.modelId) : null;
      const p = spec?.pins.find((x) => x.id === ep.pinId);
      return `${spec?.shortName ?? ep.compUid} · ${p?.name ?? ep.pinId}`;
    };

    const netStats = isReadOnlyView ? inspectTrace?.wireNetStats : undefined;
    const netNodesHtml =
      netStats && netStats.connectedPins.length > 0
        ? `<div class="trace-list">
            ${netStats.connectedPins
              .map(
                (p) => `
                  <button class="trace-row-btn" data-jump-comp="${p.compUid}" title="点击聚焦追踪此元器件">
                    <span class="trace-dot" style="background:${wireTraceMode === 'net' ? '#22d3ee' : '#38bdf8'}"></span>
                    <span class="trace-main">${p.compName} · ${p.pinName}</span>
                    ${p.holeId ? `<span class="trace-pill">${p.holeId}</span>` : '<span class="trace-pill muted">焊点</span>'}
                  </button>`
              )
              .join('')}
          </div>`
        : '';

    inspContent.innerHTML = `
      <div class="insp-header">
        <div>
          <div class="insp-title">连接导线</div>
          <div class="insp-sub">${wire.uid} · 28AWG 杜邦线 (上限 2.8A)</div>
        </div>
        <span id="m-wire-health" class="health-pill ${wHealth}">${wHealthLabel}</span>
      </div>
      <div id="m-wire-burn" class="burn-box" style="display:${wt?.burnReason ? 'block' : 'none'}">
        💥 <b>故障尸检报告：</b>${wt?.burnReason ?? ''}
      </div>
      ${
        isReadOnlyView
          ? netStats && netStats.wireCount > 1
            ? `<div class="trace-box">
                <div class="trace-box-head">
                  <span>追踪范围</span>
                  <div class="layer-switch">
                    <button class="layer-seg ${wireTraceMode === 'net' ? 'active' : ''}" data-wire-trace="net">整条网络</button>
                    <button class="layer-seg ${wireTraceMode === 'single' ? 'active' : ''}" data-wire-trace="single">单根导线</button>
                  </div>
                </div>
                <div class="trace-hint">
                  所在等电位网络共 <b>${netStats.wireCount}</b> 根导线 · <b>${netStats.pinCount}</b> 个引脚（当前测量的本线为实色高亮，再点一次本线可切换）
                </div>
              </div>`
            : `<div class="trace-box">
                <div class="trace-box-head">
                  <span>独立导通支路</span>
                  <span class="trace-pill">共 1 根导线</span>
                </div>
                <div class="trace-hint">
                  此等电位网络仅包含当前这一根导线${netStats ? `（连通 <b>${netStats.pinCount}</b> 个引脚）` : ''}
                </div>
              </div>`
          : ''
      }
      <div class="meter-grid">
        <div class="meter-card">
          <div class="meter-k">实时电流</div>
          <div class="meter-v" id="m-wire-i">${wt ? formatCurrent(wt.current) : '0.0 mA'}</div>
        </div>
        <div class="meter-card">
          <div class="meter-k">实时温度</div>
          <div class="meter-v" id="m-wire-t">${wt ? `${wt.temperature.toFixed(0)} °C` : '25 °C'}</div>
        </div>
        <div class="meter-card" style="grid-column:span 2">
          <div class="meter-k">节点电位</div>
          <div class="meter-v" id="m-wire-v">${wt ? `${wt.voltage.toFixed(2)} V` : '0.00 V'}</div>
        </div>
      </div>
      <div class="insp-desc">
        <b>端点 A：</b>${fmtEp(wire.from)}<br/>
        <b>端点 B：</b>${fmtEp(wire.to)}
      </div>
      ${
        isReadOnlyView && netStats && netStats.connectedPins.length > 0
          ? `<div class="trace-section-title">同网络连通引脚 (${netStats.connectedPins.length})</div>${netNodesHtml}`
          : ''
      }
      ${
        !isReadOnlyView
          ? `<div class="insp-controls">
              <button id="btn-del-sel" class="tb-btn danger-btn" style="justify-content:center">🗑️ 删除这根导线 (Del)</button>
            </div>`
          : ''
      }
    `;
    document.getElementById('btn-del-sel')?.addEventListener('click', cb.onDeleteSelected);
    inspContent.querySelectorAll<HTMLButtonElement>('[data-wire-trace]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.wireTrace as 'single' | 'net';
        if (mode) cb.onChangeWireTraceMode?.(mode);
      });
    });
    inspContent.querySelectorAll<HTMLButtonElement>('[data-jump-comp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const uid = btn.dataset.jumpComp;
        if (uid) cb.onFocusComp?.(uid);
      });
    });
    return;
  }

  const comp = components.find((c) => c.uid === selectedCompUid);
  if (!comp) {
    inspEmpty.classList.remove('hidden');
    inspContent.classList.add('hidden');
    return;
  }
  const spec = getCatalogItem(comp.modelId);
  const tel = simResult.components[comp.uid];
  const health = tel?.health ?? 'ok';
  const healthLabel = health === 'burned' ? '💥 已烧毁' : health === 'hot' ? '🔥 过热警告' : '✓ 正常';

  let customControlHtml = '';
  if (spec.kind === 'switch') {
    const closed = comp.switchClosed !== false;
    customControlHtml = `
      <button id="btn-toggle-sw" class="tb-btn ${closed ? 'run-btn' : ''}" style="justify-content:center;width:100%">
        🔌 当前开关：${closed ? '闭合 ON（点击断开）' : '断开 OFF（点击闭合）'}
      </button>`;
  } else if (spec.kind === 'motor') {
    customControlHtml = `
      <button id="btn-toggle-stall" class="tb-btn ${comp.stalled ? 'active' : ''}" style="justify-content:center;width:100%">
        ${comp.stalled ? '🧱 正在模拟堵转（点击松开）' : '🧱 模拟车轮卡死堵转（测过流）'}
      </button>`;
  } else if (spec.kind === 'resistor' && !isReadOnlyView) {
    const val = comp.customValue ?? spec.resistance ?? 220;
    customControlHtml = `
      <div class="insp-input-row">
        <span>阻值 (Ω)</span>
        <input id="inp-custom-val" type="number" min="1" max="100000" step="10" value="${val}" />
      </div>`;
  } else if (spec.kind === 'battery' && !isReadOnlyView) {
    const val = comp.customValue ?? spec.voltage ?? 7.4;
    customControlHtml = `
      <div class="insp-input-row">
        <span>电源电压 (V)</span>
        <input id="inp-custom-val" type="number" min="1" max="24" step="0.5" value="${val}" />
      </div>`;
  } else if (spec.kind === 'gear' && !isReadOnlyView) {
    const teeth = getGearTeeth(comp);
    customControlHtml = `
      <div class="insp-input-row">
        <span>齿轮齿数 (Z)</span>
        <input id="inp-custom-val" type="number" min="${MIN_GEAR_TEETH}" max="${MAX_GEAR_TEETH}" step="1" value="${teeth}" />
      </div>`;
  }

  const pluggedMap = new Map(cb.getPluggedHoles(comp).map((x) => [x.pinId, x.holeId]));
  const pinColorMap = isReadOnlyView && inspectTrace?.mode === 'component' ? inspectTrace.pinColorMap : {};
  const pinRows = spec.pins
    .map((p) => {
      const pv = tel?.pinVoltages[p.id] ?? 0;
      const holeId = pluggedMap.get(p.id);
      const holeText = holeId ? `<span style="color:#4ade80">${holeId}</span>` : '<span style="color:#64748b">悬空</span>';
      const dot = pinColorMap[p.id]
        ? `<span class="trace-dot" style="background:${pinColorMap[p.id]}"></span>`
        : '';
      return `<tr><td><span class="pin-name-cell">${dot}${p.name}</span></td><td>${holeText}</td><td data-pin-v="${p.id}">${pv.toFixed(2)} V</td></tr>`;
    })
    .join('');

  const compConns =
    isReadOnlyView && inspectTrace?.mode === 'component' ? inspectTrace.compConnections : [];
  const viaTagMap: Record<string, string> = {
    'direct-wire': '直连导线',
    'breadboard-wire': '铜条+导线',
    'breadboard-strip': '同列铜条直连',
    unconnected: '悬空'
  };
  const compConnHtml =
    compConns.length > 0
      ? `<div class="trace-section-title">向外连接追踪（1 跳直连）</div>
         <div class="trace-list">
           ${compConns
             .map((c) => {
               const clickable = Boolean(c.targetCompUid || c.wireUid);
               const dataAttr = c.targetCompUid
                 ? `data-jump-comp="${c.targetCompUid}"`
                 : c.wireUid
                   ? `data-jump-wire="${c.wireUid}"`
                   : '';
               const targetLabel = c.targetPinName
                 ? `${c.targetCompName} · ${c.targetPinName}`
                 : c.targetCompName;
               return `
                 <button class="trace-row-btn ${clickable ? '' : 'is-static'}" ${dataAttr} ${clickable ? 'title="点击跳转聚焦"' : 'disabled'}>
                   <span class="trace-dot" style="background:${c.pinColorHex}"></span>
                   <span class="trace-main">
                     <b>${c.pinName}</b>
                     <span class="trace-arrow">→</span>
                     ${targetLabel}
                   </span>
                   <span class="trace-pill ${c.via === 'unconnected' ? 'muted' : c.via === 'breadboard-strip' ? 'strip' : ''}">${viaTagMap[c.via] ?? ''}</span>
                 </button>`;
             })
             .join('')}
         </div>`
      : '';

  inspContent.innerHTML = `
    <div class="insp-header">
      <div>
        <div class="insp-title">${spec.name}</div>
        <div class="insp-sub">${spec.specBadge}</div>
      </div>
      <span id="m-health" class="health-pill ${health}">${healthLabel}</span>
    </div>
    <div class="insp-desc">${spec.description}</div>
    <div id="m-burn-box" class="burn-box" style="display:${tel?.burnReason ? 'block' : 'none'}">
      💥 <b>故障尸检报告：</b>${tel?.burnReason ?? ''}
    </div>
    ${
      spec.pins.length > 0
        ? `<div class="meter-grid">
            <div class="meter-card"><div class="meter-k">${spec.kind === 'regulator' ? '稳压输出' : '两端压差'}</div><div class="meter-v" id="m-v">${(tel?.voltage ?? 0).toFixed(2)} V</div></div>
            <div class="meter-card"><div class="meter-k">实时电流</div><div class="meter-v" id="m-i">${formatCurrent(tel?.current ?? 0)}</div></div>
            <div class="meter-card"><div class="meter-k">消耗功率</div><div class="meter-v" id="m-p">${(tel?.power ?? 0).toFixed(2)} W</div></div>
            <div class="meter-card"><div class="meter-k">实时温度</div><div class="meter-v" id="m-t">${(tel?.temperature ?? 25).toFixed(0)} °C</div></div>
          </div>`
        : ''
    }
    ${
      customControlHtml || !isReadOnlyView
        ? `<div class="insp-controls">
            ${customControlHtml}
            ${
              !isReadOnlyView
                ? `<div class="insp-layer-row">
                    <span>所在层级 <span style="color:#64748b">([ / ])</span></span>
                    <div class="layer-switch">
                      <button class="layer-seg ${(comp.y ?? 0) < 0.8 ? 'active' : ''}" data-set-layer="0">1层</button>
                      <button class="layer-seg ${(comp.y ?? 0) >= 0.8 && (comp.y ?? 0) < 2.4 ? 'active' : ''}" data-set-layer="1">2层</button>
                      <button class="layer-seg ${(comp.y ?? 0) >= 2.4 ? 'active' : ''}" data-set-layer="2">3层</button>
                    </div>
                  </div>
                  <div class="insp-btn-row">
                    <button id="btn-rot-sel" class="tb-btn" style="justify-content:center">↻ 旋转 90° (R)</button>
                    <button id="btn-del-sel" class="tb-btn danger-btn" style="justify-content:center">🗑️ 删除 (Del)</button>
                  </div>`
                : ''
            }
          </div>`
        : ''
    }
    ${
      spec.pins.length > 0
        ? `<table class="pin-table"><thead><tr><th>针脚</th><th>面包板孔</th><th>电位</th></tr></thead><tbody>${pinRows}</tbody></table>`
        : ''
    }
    ${compConnHtml}
  `;

  document.getElementById('btn-toggle-sw')?.addEventListener('click', () => cb.onToggleSwitch(comp));
  document.getElementById('btn-toggle-stall')?.addEventListener('click', () => cb.onToggleStall(comp));
  document.getElementById('inp-custom-val')?.addEventListener('change', (ev) => {
    const inp = ev.target as HTMLInputElement;
    const raw = Number(inp.value);
    if (!Number.isFinite(raw) || raw <= 0) return;
    const min = spec.kind === 'battery' ? 0.5 : spec.kind === 'gear' ? MIN_GEAR_TEETH : 1;
    const max = spec.kind === 'battery' ? 24 : spec.kind === 'gear' ? MAX_GEAR_TEETH : 100000;
    const clamped = spec.kind === 'gear'
      ? Math.max(min, Math.min(max, Math.round(raw)))
      : Math.max(min, Math.min(max, raw));
    if (clamped !== raw) inp.value = String(clamped);
    cb.onChangeCustomValue(comp, clamped);
  });
  document.getElementById('btn-rot-sel')?.addEventListener('click', () => cb.onRotateSelected(comp));
  document.getElementById('btn-del-sel')?.addEventListener('click', cb.onDeleteSelected);
  inspContent.querySelectorAll<HTMLButtonElement>('[data-set-layer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.setLayer);
      if (!Number.isNaN(idx)) cb.onChangeElevation(comp, idx * LAYER_HEIGHT);
    });
  });
  inspContent.querySelectorAll<HTMLButtonElement>('[data-jump-comp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const uid = btn.dataset.jumpComp;
      if (uid) cb.onFocusComp?.(uid);
    });
  });
  inspContent.querySelectorAll<HTMLButtonElement>('[data-jump-wire]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const uid = btn.dataset.jumpWire;
      if (uid) cb.onFocusWire?.(uid);
    });
  });
}

export function updateInspectorLiveNumbers(
  inspContent: HTMLElement,
  selectedCompUid: string | null,
  selectedWireUid: string | null,
  simResult: SimFrameResult
) {
  if (selectedWireUid) {
    const wt = simResult.wires[selectedWireUid];
    if (wt) {
      const elI = document.getElementById('m-wire-i');
      const elV = document.getElementById('m-wire-v');
      const elT = document.getElementById('m-wire-t');
      const elH = document.getElementById('m-wire-health');
      const elB = document.getElementById('m-wire-burn');
      if (elI) elI.textContent = formatCurrent(wt.current);
      if (elV) elV.textContent = `${wt.voltage.toFixed(2)} V`;
      if (elT) elT.textContent = `${wt.temperature.toFixed(0)} °C`;
      if (elH) {
        elH.className = `health-pill ${wt.health}`;
        elH.textContent = wt.health === 'burned' ? '💥 已熔断' : wt.health === 'hot' ? '🔥 导线发烫' : '✓ 正常导通';
      }
      if (elB) {
        if (wt.burnReason) {
          elB.style.display = 'block';
          elB.innerHTML = `💥 <b>故障尸检报告：</b>${wt.burnReason}`;
        } else {
          elB.style.display = 'none';
        }
      }
    }
    return;
  }
  if (!selectedCompUid) return;
  const tel = simResult.components[selectedCompUid];
  if (!tel) return;

  const setText = (id: string, txt: string) => {
    const el = document.getElementById(id);
    if (el) el.textContent = txt;
  };
  setText('m-v', `${tel.voltage.toFixed(2)} V`);
  setText('m-i', formatCurrent(tel.current));
  setText('m-p', `${tel.power.toFixed(2)} W`);
  setText('m-t', `${tel.temperature.toFixed(0)} °C`);

  const hEl = document.getElementById('m-health');
  if (hEl) {
    hEl.className = `health-pill ${tel.health}`;
    hEl.textContent = tel.health === 'burned' ? '💥 已烧毁' : tel.health === 'hot' ? '🔥 过热警告' : '✓ 正常';
  }
  const bEl = document.getElementById('m-burn-box');
  if (bEl) {
    if (tel.burnReason) {
      bEl.style.display = 'block';
      bEl.innerHTML = `💥 <b>故障尸检报告：</b>${tel.burnReason}`;
    } else {
      bEl.style.display = 'none';
    }
  }
  Object.entries(tel.pinVoltages).forEach(([pid, v]) => {
    const td = inspContent.querySelector(`[data-pin-v="${pid}"]`);
    if (td) td.textContent = `${v.toFixed(2)} V`;
  });
}

export function createAlertStackUpdater(alertStack: HTMLElement) {
  let lastHash = '';
  return (simResult: SimFrameResult) => {
    const msgs = [
      ...simResult.errors.map((e) => ({ cls: 'error', text: `💥 ${e}` })),
      ...simResult.warnings.map((w) => ({ cls: 'warn', text: `🔥 ${w}` }))
    ];
    const hash = msgs.map((m) => m.text).join('|');
    if (hash === lastHash) return;
    lastHash = hash;
    alertStack.innerHTML = msgs
      .slice(0, 4)
      .map((m) => `<div class="sim-alert ${m.cls}">${m.text}</div>`)
      .join('');
  };
}
