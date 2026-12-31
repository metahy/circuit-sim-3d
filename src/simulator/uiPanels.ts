import { CATEGORY_META, DOMAIN_META, GEAR_MODULE_MM, getCatalogItem, getSwitchPositionLabel, LAYER_HEIGHT, MAX_COMPONENT_ELEVATION, PART_CATALOG, WIRE_PALETTE_ITEMS } from './catalog';
import { InspectTraceResult } from './circuitTrace';
import {
  getAxleLengthMm,
  getCarrierDimensions,
  getGearTeeth,
  getMotorPinionTeeth,
  MAX_AXLE_MM,
  MAX_CHASSIS_D_MM,
  MAX_CHASSIS_W_MM,
  MAX_DECK_D_MM,
  MAX_DECK_W_MM,
  MAX_GEAR_TEETH,
  MAX_MOTOR_PINION_TEETH,
  MECH_MM_TO_WORLD,
  MIN_AXLE_MM,
  MIN_CHASSIS_D_MM,
  MIN_CHASSIS_W_MM,
  MIN_DECK_D_MM,
  MIN_DECK_W_MM,
  MIN_GEAR_TEETH,
  MIN_MOTOR_PINION_TEETH,
  MOTOR_PINION_TEETH
} from './drivetrain';
import { formatMcuPowerBadge } from './mcuEngine';
import { escapeHtml } from './projectStorage';
import {
  McuComponentTelemetry,
  SimComponentInstance,
  SimFrameResult,
  SimPartCatalogItem,
  SimWireInstance,
  WireEndpoint,
  WirePaletteItem
} from './types';

const collapsedCategoryKeys = new Set<string>(['cat:semiconductor', 'cat:chassis', 'cat:drivetrain']);
const boundPaletteScrollContainers = new WeakSet<HTMLElement>();
let paletteTooltipEl: HTMLDivElement | null = null;
let paletteTooltipSuppressed = false;

function getPaletteTooltipEl(): HTMLDivElement {
  if (!paletteTooltipEl) {
    paletteTooltipEl = document.createElement('div');
    paletteTooltipEl.className = 'pal-hover-tip hidden';
    paletteTooltipEl.setAttribute('role', 'tooltip');
    document.body.appendChild(paletteTooltipEl);
  }
  return paletteTooltipEl;
}

function positionPaletteTooltip(clientX: number, clientY: number) {
  const tip = paletteTooltipEl;
  if (!tip || tip.classList.contains('hidden')) return;
  const pad = 12;
  const offsetX = 16;
  const offsetY = 14;
  const rect = tip.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  let left = clientX + offsetX;
  let top = clientY + offsetY;
  if (left + rect.width + pad > vw) {
    left = Math.max(pad, clientX - rect.width - offsetX);
  }
  if (top + rect.height + pad > vh) {
    top = Math.max(pad, clientY - rect.height - offsetY);
  }
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
}

function showPaletteTooltip(html: string, clientX: number, clientY: number) {
  if (paletteTooltipSuppressed) return;
  const tip = getPaletteTooltipEl();
  tip.innerHTML = html;
  tip.classList.remove('hidden');
  positionPaletteTooltip(clientX, clientY);
}

export function setPaletteTooltipSuppressed(suppressed: boolean) {
  paletteTooltipSuppressed = suppressed;
  if (suppressed) hidePaletteTooltip();
}

export function hidePaletteTooltip() {
  if (paletteTooltipEl) {
    paletteTooltipEl.classList.add('hidden');
  }
}

function buildPartSpecPills(item: SimPartCatalogItem): { text: string; warn?: boolean }[] {
  const pills: { text: string; warn?: boolean }[] = [];
  if (item.voltage !== undefined) {
    pills.push({ text: item.kind === 'regulator' ? `输出 ${item.voltage}V` : `${item.voltage}V` });
  }
  if (item.forwardVoltage !== undefined) {
    pills.push({ text: `Vf ${item.forwardVoltage}V` });
  }
  if (item.resistance !== undefined) {
    const r = item.resistance;
    pills.push({ text: r >= 1000 ? `${r / 1000}kΩ` : `${r}Ω` });
  }
  if (item.internalResistance !== undefined) {
    pills.push({ text: `内阻 ${item.internalResistance}Ω` });
  }
  if (item.capacitance !== undefined) {
    const uF = item.capacitance * 1e6;
    pills.push({ text: uF >= 1 ? `${Math.round(uF)}µF` : `${uF}µF` });
  }
  if (item.maxCurrent !== undefined) {
    const cur = item.maxCurrent >= 1 ? `${item.maxCurrent}A` : `${Math.round(item.maxCurrent * 1000)}mA`;
    pills.push({ text: `耐流 ${cur}` });
  }
  if (item.maxPower !== undefined) {
    pills.push({ text: `耐功 ${item.maxPower}W` });
  }
  if (item.maxVoltage !== undefined) {
    pills.push({ text: `耐压 ${item.maxVoltage}V` });
  }
  if (item.polarized === true) {
    pills.push({ text: '⚠ 有极性', warn: true });
  } else if (item.polarized === false) {
    pills.push({ text: '无极性' });
  }
  if (pills.length === 0 && item.specBadge) {
    pills.push({ text: item.specBadge });
  }
  return pills;
}

function renderPartTooltipHtml(item: SimPartCatalogItem, catLabel: string, catIcon: string): string {
  const pills = buildPartSpecPills(item);
  const pillsHtml = pills
    .map(
      (p) => `<span class="pal-tip-pill${p.warn ? ' is-warn' : ''}">${escapeHtml(p.text)}</span>`
    )
    .join('');
  const pinsHtml =
    item.pins.length > 0
      ? `<div class="pal-tip-pins">
          <span class="pal-tip-pins-label">引脚 (${item.pins.length})</span>
          <div class="pal-tip-pins-list">
            ${item.pins
              .map((p) => {
                const polCls = p.polarity === '+' ? ' is-pos' : p.polarity === '-' ? ' is-neg' : '';
                return `<span class="pal-tip-pin${polCls}">${escapeHtml(p.name)}</span>`;
              })
              .join('')}
          </div>
        </div>`
      : '';

  return `
    <div class="pal-tip-head">
      <div class="pal-tip-title">${escapeHtml(item.name)}</div>
      <span class="pal-tip-cat">${escapeHtml(catIcon)} ${escapeHtml(catLabel)}</span>
    </div>
    <div class="pal-tip-specs">${pillsHtml}</div>
    <div class="pal-tip-desc">${escapeHtml(item.description)}</div>
    ${pinsHtml}
    <div class="pal-tip-foot">拖拽到工作台精准摆放 · 单击快捷放置</div>
  `;
}

function isLightWireColor(hex: number): boolean {
  const r = (hex >> 16) & 0xff;
  const g = (hex >> 8) & 0xff;
  const b = hex & 0xff;
  return r * 0.299 + g * 0.587 + b * 0.114 > 175;
}

function renderWireTooltipHtml(w: WirePaletteItem): string {
  return `
    <div class="pal-tip-head">
      <div class="pal-tip-title">
        <span class="pal-wire-dot" style="background:${escapeHtml(w.css)}"></span>
        ${escapeHtml(w.name)}
      </div>
      <span class="pal-tip-cat">🔌 连接导线</span>
    </div>
    <div class="pal-tip-specs">
      <span class="pal-tip-pill">${escapeHtml(w.badge)}</span>
      <span class="pal-tip-pill">28AWG</span>
      <span class="pal-tip-pill">耐流 2.8A</span>
    </div>
    <div class="pal-tip-desc">插面包板孔位自动出杜邦插头，直连元件引脚自动呈焊点飞线；持续超过 2.8A 会发烫熔断。</div>
    <div class="pal-tip-foot">单击即选色进入连续连线 · 再点当前色块或 Esc / 右键退出</div>
  `;
}

export const MIN_DISPLAY_CURRENT = 0.05e-6;

export function formatCurrent(amps: number): string {
  const abs = Math.abs(amps);
  if (abs < MIN_DISPLAY_CURRENT) return '0.0 mA';
  if (abs < 0.001) return `${(amps * 1e6).toFixed(1)} µA`;
  if (abs < 1) return `${(amps * 1000).toFixed(1)} mA`;
  return `${amps.toFixed(2)} A`;
}

export interface PaletteCallbacks {
  onPickWire: (wire: WirePaletteItem) => void;
  onStartDragPart: (modelId: string, e: PointerEvent) => void;
}

export function renderPalettePanel(
  paletteList: HTMLElement,
  filterText: string,
  activeWiringColor: number | null,
  cb: PaletteCallbacks
) {
  const q = filterText.trim().toLowerCase();
  hidePaletteTooltip();
  if (!boundPaletteScrollContainers.has(paletteList)) {
    boundPaletteScrollContainers.add(paletteList);
    paletteList.addEventListener('scroll', hidePaletteTooltip, { passive: true });
    paletteList.addEventListener('mouseleave', hidePaletteTooltip);
  }
  paletteList.innerHTML = '';

  const attachHoverTip = (el: HTMLElement, htmlBuilder: () => string) => {
    el.addEventListener('mouseenter', (e) => showPaletteTooltip(htmlBuilder(), e.clientX, e.clientY));
    el.addEventListener('mousemove', (e) => positionPaletteTooltip(e.clientX, e.clientY));
    el.addEventListener('mouseleave', hidePaletteTooltip);
  };

  const buildCollapsibleCategory = (
    key: string,
    icon: string,
    label: string,
    count: number,
    useTwoCol: boolean,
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
    wrap.className = `pal-items${useTwoCol ? ' is-grid' : ''}${isCollapsed ? ' collapsed' : ''}`;
    buildItems(wrap);

    header.addEventListener('click', () => {
      hidePaletteTooltip();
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

    // Circuit domain includes 🔌 连接导线 right at the top as one compact horizontal 8-swatch strip!
    if (domain.id === 'circuit') {
      const wireMatches = WIRE_PALETTE_ITEMS.filter(
        (w) =>
          !q ||
          '连接导线'.includes(q) ||
          '杜邦'.includes(q) ||
          '飞线'.includes(q) ||
          'wire'.includes(q) ||
          w.name.toLowerCase().includes(q) ||
          w.badge.toLowerCase().includes(q)
      );
      if (wireMatches.length > 0) {
        domainSections.push(
          buildCollapsibleCategory('wires', '🔌', '连接导线', wireMatches.length, false, (wWrap) => {
            const strip = document.createElement('div');
            strip.className = 'wire-swatch-row';
            for (const w of wireMatches) {
              const btn = document.createElement('button');
              btn.type = 'button';
              const isSelected = activeWiringColor !== null && activeWiringColor === w.color;
              btn.className = `wire-swatch${isSelected ? ' is-active' : ''}${isLightWireColor(w.color) ? ' is-light' : ''}`;
              btn.style.background = w.css;
              btn.setAttribute('aria-label', `${w.name}（${w.badge}）`);
              btn.innerHTML = isSelected ? '<span class="wire-swatch-check">✓</span>' : '';
              attachHoverTip(btn, () => renderWireTooltipHtml(w));
              btn.addEventListener('click', () => {
                hidePaletteTooltip();
                cb.onPickWire(w);
              });
              strip.appendChild(btn);
            }
            wWrap.appendChild(strip);
          })
        );
      }
    }

    for (const cat of CATEGORY_META.filter((c) => c.domain === domain.id)) {
      const catMatches = !q || cat.label.toLowerCase().includes(q);
      const items = PART_CATALOG.filter(
        (item) =>
          item.category === cat.id &&
          (catMatches ||
            item.name.toLowerCase().includes(q) ||
            item.shortName.toLowerCase().includes(q) ||
            item.specBadge.toLowerCase().includes(q) ||
            item.description.toLowerCase().includes(q))
      );
      if (items.length === 0) continue;

      const monoLeds = cat.id === 'indicator' ? items.filter((item) => item.kind === 'led') : [];
      const regularItems = monoLeds.length > 0 ? items.filter((item) => item.kind !== 'led') : items;
      // Multi-item categories (including 400 + 830 breadboards!) use crisp 2-col cards; single search hits stay full-width
      const useGrid = regularItems.length >= 2;

      domainSections.push(
        buildCollapsibleCategory(`cat:${cat.id}`, cat.icon, cat.label, items.length, useGrid, (wrap) => {
          if (monoLeds.length > 0) {
            const strip = document.createElement('div');
            strip.className = 'pal-led-strip';
            strip.innerHTML = `
              <span class="pal-led-strip-meta">
                <span class="pal-name">5mm LED</span>
                <span class="pal-badge">拖色块放置</span>
              </span>
              <div class="pal-led-swatches"></div>
            `;
            const swWrap = strip.querySelector('.pal-led-swatches') as HTMLElement;
            const ledSwatchColors: Record<string, string> = {
              'led-red': '#ef4444',
              'led-green': '#22c55e',
              'led-blue': '#3b82f6'
            };
            for (const led of monoLeds) {
              const sw = document.createElement('button');
              sw.type = 'button';
              sw.className = 'pal-led-swatch';
              const hex =
                ledSwatchColors[led.modelId] ??
                `#${(led.ledColor ?? 0xef4444).toString(16).padStart(6, '0')}`;
              sw.style.setProperty('--led-c', hex);
              sw.setAttribute('aria-label', led.name);
              attachHoverTip(sw, () => renderPartTooltipHtml(led, cat.label, cat.icon));
              sw.addEventListener('pointerdown', (e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                hidePaletteTooltip();
                cb.onStartDragPart(led.modelId, e);
              });
              swWrap.appendChild(sw);
            }
            wrap.appendChild(strip);
          }

          for (const item of regularItems) {
            const card = document.createElement('div');
            card.className = `pal-item${useGrid ? ' is-compact' : ''}`;
            card.innerHTML = `
              <span class="pal-item-top"><span class="pal-name">${escapeHtml(item.shortName)}</span></span>
              <span class="pal-badge">${escapeHtml(item.specBadge)}</span>
            `;
            attachHoverTip(card, () => renderPartTooltipHtml(item, cat.label, cat.icon));
            card.addEventListener('pointerdown', (e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              hidePaletteTooltip();
              cb.onStartDragPart(item.modelId, e);
            });
            wrap.appendChild(card);
          }
        })
      );
    }

    if (domainSections.length === 0) continue;
    const domainGroup = document.createElement('div');
    domainGroup.className = `pal-domain-group domain-${domain.id}`;

    const domainHead = document.createElement('div');
    domainHead.className = `pal-domain-header domain-${domain.id}`;
    domainHead.innerHTML = `<span>${domain.icon} ${domain.label}</span>`;
    domainGroup.appendChild(domainHead);

    const domainBody = document.createElement('div');
    domainBody.className = 'pal-domain-body';
    domainSections.forEach((sec) => domainBody.appendChild(sec));
    domainGroup.appendChild(domainBody);

    paletteList.appendChild(domainGroup);
  }
}

function formatLdrMeta(light: number): { icon: string; fmtR: string } {
  const rLdr = 1000 * Math.pow(100, 1 - light / 100);
  const fmtR = rLdr >= 1000 ? `${(rLdr / 1000).toFixed(1)}kΩ` : `${Math.round(rLdr)}Ω`;
  const icon = light < 25 ? '🌑' : light > 75 ? '☀️' : '⛅';
  return { icon, fmtR };
}

function formatRfStatusHtml(vSup: number, mask: number, vMax = 6.2): string {
  const powered = vSup >= 2.8 && vSup <= vMax;
  const badge = powered
    ? '<span style="color:#4ade80">5V 正常</span>'
    : vSup > vMax
      ? '<span style="color:#f87171">超压危险!</span>'
      : '<span style="color:#94a3b8">未供电</span>';
  return `<span>供电：<b>${vSup.toFixed(2)} V</b> · ${badge}</span>
    <span class="rf-status-vt">VT：<b>${powered && mask !== 0 ? 'HIGH' : 'LOW'}</b></span>`;
}

function formatRelayStateHtml(closed: boolean): string {
  return `触点状态：<b style="color:${closed ? '#4ade80' : '#94a3b8'}">${closed ? '🟢 已吸合 (COM → NO 导通)' : '⚪ 释放态 (COM → NC 导通)'}</b>`;
}

function formatL293dStatusHtml(pv?: Record<string, number>): string {
  const vg = pv?.gnd1 ?? 0;
  const v1 = (pv?.vcc1 ?? 0) - vg;
  const v2 = (pv?.vcc2 ?? 0) - vg;
  const enA = (pv?.en12 ?? 0) - vg >= 2.0;
  const enB = (pv?.en34 ?? 0) - vg >= 2.0;
  return `VCC1 逻辑：<b>${v1.toFixed(1)}V</b> ｜ VCC2 电机：<b>${v2.toFixed(1)}V</b><br/>通道A (1,2EN)：<b>${enA ? '使能' : '关断'}</b> ｜ 通道B (3,4EN)：<b>${enB ? '使能' : '关断'}</b>`;
}

function formatRgbReadoutHtml(rgb?: [number, number, number]): string {
  const [br, bg, bb] = rgb ?? [0, 0, 0];
  return `亮度：<span style="color:#f87171">R ${Math.round(Math.min(1, br) * 100)}%</span> · <span style="color:#4ade80">G ${Math.round(Math.min(1, bg) * 100)}%</span> · <span style="color:#60a5fa">B ${Math.round(Math.min(1, bb) * 100)}%</span>`;
}

export interface InspectorCallbacks {
  getPluggedHoles: (comp: SimComponentInstance) => { pinId: string; holeId: string | null }[];
  getElevation: (comp: SimComponentInstance) => number;
  getAssemblyMoveState: (comp: SimComponentInstance) => { count: number; active: boolean } | null;
  onToggleAssemblyMove: (comp: SimComponentInstance) => void;
  onSetExactElevation: (comp: SimComponentInstance, y: number) => void;
  onToggleSwitch: (comp: SimComponentInstance) => void;
  onSetButtonPressed?: (comp: SimComponentInstance, pressed: boolean) => void;
  onSetRfChannelPressed: (comp: SimComponentInstance, channel: number, pressed: boolean) => void;
  onToggleStall: (comp: SimComponentInstance) => void;
  onChangeCustomValue: (comp: SimComponentInstance, value: number, recordUndo?: boolean) => void;
  onChangeCustomSize?: (comp: SimComponentInstance, w: number, d: number) => void;
  onChangeElevation: (comp: SimComponentInstance, targetY: number) => void;
  onRotateSelected: (comp: SimComponentInstance) => void;
  onDeleteSelected: () => void;
  onChangeWireTraceMode?: (mode: 'single' | 'net') => void;
  onChangeWireColor?: (wire: SimWireInstance, color: number) => void;
  onFocusComp?: (compUid: string) => void;
  onFocusWire?: (wireUid: string) => void;
  onOpenMcuEditor?: (comp: SimComponentInstance) => void;
  onResetMcu?: (comp: SimComponentInstance) => void;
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
      if (ep.type === 'hole') return `面包板孔 ${escapeHtml(ep.holeId)}`;
      const c = components.find((x) => x.uid === ep.compUid);
      const spec = c ? getCatalogItem(c.modelId) : null;
      const p = spec?.pins.find((x) => x.id === ep.pinId);
      return `${escapeHtml(spec?.shortName ?? ep.compUid)} · ${escapeHtml(p?.name ?? ep.pinId)}`;
    };

    const netStats = isReadOnlyView ? inspectTrace?.wireNetStats : undefined;
    const netNodesHtml =
      netStats && netStats.connectedPins.length > 0
        ? `<div class="trace-list">
            ${netStats.connectedPins
              .map(
                (p) => `
                  <button class="trace-row-btn" data-jump-comp="${escapeHtml(p.compUid)}" title="点击聚焦追踪此元器件">
                    <span class="trace-dot" style="background:${wireTraceMode === 'net' ? '#22d3ee' : '#38bdf8'}"></span>
                    <span class="trace-main">${escapeHtml(p.compName)} · ${escapeHtml(p.pinName)}</span>
                    ${p.holeId ? `<span class="trace-pill">${escapeHtml(p.holeId)}</span>` : '<span class="trace-pill muted">焊点</span>'}
                  </button>`
              )
              .join('')}
          </div>`
        : '';

    inspContent.innerHTML = `
      <div class="insp-header">
        <div>
          <div class="insp-title">连接导线</div>
          <div class="insp-sub">${escapeHtml(wire.uid)} · 28AWG 连接导线 (上限 2.8A)</div>
        </div>
        <span id="m-wire-health" class="health-pill ${wHealth}">${wHealthLabel}</span>
      </div>
      <div id="m-wire-burn" class="burn-box" style="display:${wt?.burnReason ? 'block' : 'none'}">
        💥 <b>故障尸检报告：</b>${escapeHtml(wt?.burnReason ?? '')}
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
              <div class="insp-wire-color-box">
                <div class="insp-wire-color-head">导线颜色</div>
                <div class="wire-swatch-row">
                  ${WIRE_PALETTE_ITEMS.map((item) => {
                    const active = item.color === wire.color;
                    const lightCls = isLightWireColor(item.color) ? ' is-light' : '';
                    return `<button type="button" class="wire-swatch${active ? ' is-active' : ''}${lightCls}" data-wire-color="${item.color}" style="background:${escapeHtml(item.css)}" title="${escapeHtml(`${item.name} · ${item.badge}`)}">${active ? '<span class="wire-swatch-check">✓</span>' : ''}</button>`;
                  }).join('')}
                </div>
              </div>
              <button id="btn-del-sel" class="tb-btn danger-btn" style="justify-content:center">🗑️ 删除这根导线 (Del)</button>
            </div>`
          : ''
      }
    `;
    document.getElementById('btn-del-sel')?.addEventListener('click', cb.onDeleteSelected);
    inspContent.querySelectorAll<HTMLButtonElement>('[data-wire-color]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextColor = Number(btn.dataset.wireColor);
        if (Number.isFinite(nextColor) && nextColor !== wire.color) {
          cb.onChangeWireColor?.(wire, nextColor);
        }
      });
    });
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
  const voltageLabel = spec.kind === 'regulator' ? '稳压输出'
    : spec.kind === 'potentiometer' ? '滑动端压差'
    : spec.kind === 'mcu' ? 'VCC 供电'
    : spec.kind === 'ne555' ? 'OUT 输出'
    : spec.kind === 'lm393' ? 'OUT1 输出'
    : spec.kind === 'nmos' ? '漏源电压 VDS' : '两端压差';
  const assembly = isReadOnlyView ? null : cb.getAssemblyMoveState(comp);
  const tel = simResult.components[comp.uid];
  const health = tel?.health ?? 'ok';
  const healthLabel = health === 'burned' ? '💥 已烧毁' : health === 'hot' ? '🔥 过热警告' : '✓ 正常';

  let customControlHtml = '';
  if (spec.kind === 'switch') {
    const closed = comp.switchClosed !== false;
    const position = getSwitchPositionLabel(spec, closed);
    customControlHtml = `
      <button id="btn-toggle-sw" class="tb-btn ${closed ? 'run-btn' : ''}" style="justify-content:center;width:100%">
        🔌 ${position} · 切换到 ${getSwitchPositionLabel(spec, !closed)}
      </button>`;
  } else if (spec.kind === 'button') {
    const pressed = comp.switchClosed === true;
    customControlHtml = `
      <button id="btn-press-tact" class="tb-btn ${pressed ? 'run-btn' : ''}" style="justify-content:center;width:100%">
        👆 ${pressed ? '已按下接通（松开弹起）' : '按住触发接通（点动）'}
      </button>
      <button id="btn-toggle-sw" class="tb-btn" style="justify-content:center;width:100%">
        📌 ${pressed ? '解除锁定（恢复常开）' : '锁定按下（方便检查电位）'}
      </button>`;
  } else if (spec.kind === 'dpdt') {
    const pos = Math.round(comp.customValue ?? 0);
    customControlHtml = `
      <div class="insp-section-title" style="margin-top:0">三档拨动位置 (ON-OFF-ON)</div>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px">
        <button data-dpdt-pos="-1" class="tb-btn ${pos < 0 ? 'active' : ''}" style="justify-content:center;padding:5px 4px">⬅ 左通</button>
        <button data-dpdt-pos="0" class="tb-btn ${pos === 0 ? 'active' : ''}" style="justify-content:center;padding:5px 4px">⏹ 断开</button>
        <button data-dpdt-pos="1" class="tb-btn ${pos > 0 ? 'active' : ''}" style="justify-content:center;padding:5px 4px">右通 ➡</button>
      </div>`;
  } else if (spec.kind === 'ldr') {
    const light =
      comp.customValue !== undefined && Number.isFinite(comp.customValue)
        ? Math.max(0, Math.min(100, Math.round(comp.customValue)))
        : 50;
    const { icon, fmtR } = formatLdrMeta(light);
    customControlHtml = `
      <div class="pot-slider-box">
        <div class="pot-slider-head">
          <span>环境光照强度</span>
          <b id="ldr-pct-val">${icon} ${light}%</b>
        </div>
        <input id="inp-ldr-slider" class="pot-slider" type="range" min="0" max="100" step="1" value="${light}" />
        <div class="pot-slider-sub" id="ldr-res-val">当前等效阻值：${fmtR}（暗态 100kΩ → 强光 1kΩ）</div>
      </div>`;
  } else if (spec.kind === 'rf_yk04') {
    const mask = Math.round(comp.customValue ?? 0) & 0x0f;
    const vSup = tel?.voltage ?? 0;
    const keys = [
      { ch: 0, lbl: 'A · D0', col: '#ef4444' },
      { ch: 1, lbl: 'B · D1', col: '#f59e0b' },
      { ch: 2, lbl: 'C · D2', col: '#22c55e' },
      { ch: 3, lbl: 'D · D3', col: '#38bdf8' }
    ];
    customControlHtml = `
      <div id="m-rf-status" class="rf-status" data-rf-mask="${mask}" data-rf-vmax="${spec.maxVoltage ?? 6.2}">
        ${formatRfStatusHtml(vSup, mask, spec.maxVoltage ?? 6.2)}
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">
        ${keys
          .map((k) => {
            const on = ((mask >> k.ch) & 1) === 1;
            return `<button data-rf-ch="${k.ch}" class="tb-btn ${on ? 'run-btn' : ''}" style="justify-content:center;padding:6px 4px;border-color:${on ? k.col : ''}">
              <span class="pal-wire-dot" style="background:${k.col}"></span>${k.lbl}
            </button>`;
          })
          .join('')}
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px;gap:6px">
        <span class="insp-pot-meta">按住点动触发（点右侧锁存可测组合键）</span>
        ${mask !== 0 ? '<button id="btn-rf-clear" class="tb-btn" style="padding:2px 7px;font-size:11px">全清</button>' : ''}
      </div>
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin-top:5px">
        ${keys
          .map((k) => {
            const on = ((mask >> k.ch) & 1) === 1;
            return `<button data-rf-latch="${k.ch}" class="tb-btn ${on ? 'active' : ''}" style="justify-content:center;padding:3px 2px;font-size:10px" title="锁存/取消键 ${k.lbl}">📌${k.lbl[0]}</button>`;
          })
          .join('')}
      </div>`;
  } else if (spec.kind === 'relay') {
    customControlHtml = `
      <div id="m-relay-state" class="insp-pot-meta">
        ${formatRelayStateHtml(Boolean(tel?.relayClosed))}
      </div>`;
  } else if (spec.kind === 'mcu') {
    const isBurned = tel?.mcu?.powerState === 'burned';
    customControlHtml = `
      <div class="mcu-insp-card">
        <div id="m-mcu-status">${formatMcuStatusHtml(tel?.mcu, simResult.running)}</div>
        <div style="display:flex;gap:6px">
          <button id="btn-mcu-edit" type="button" class="tb-btn ${isReadOnlyView ? '' : 'run-btn'}" style="flex:1;justify-content:center">
            ${isReadOnlyView ? '👁️ 查看固件代码' : '💻 编辑代码 / 在线烧录'}
          </button>
          ${isReadOnlyView ? '' : `<button id="btn-mcu-reset" type="button" class="tb-btn" style="padding:5px 10px" title="复位单片机"${isBurned ? ' disabled' : ''}>↻</button>`}
        </div>
      </div>`;
  } else if (spec.kind === 'l293d') {
    customControlHtml = `
      <div id="m-l293d-status" class="insp-pot-meta">
        ${formatL293dStatusHtml(tel?.pinVoltages)}
      </div>`;
  } else if (spec.kind === 'rgb_led') {
    customControlHtml = `
      <div id="m-rgb-readout" class="insp-pot-meta">
        ${formatRgbReadoutHtml(tel?.rgbBrightness)}
      </div>`;
  } else if (spec.kind === 'potentiometer') {
    const pct =
      comp.customValue !== undefined && Number.isFinite(comp.customValue)
        ? Math.max(0, Math.min(100, Math.round(comp.customValue)))
        : 50;
    const rTot = spec.resistance ?? 10000;
    const fmtK = (ohms: number) => (ohms >= 1000 ? `${(ohms / 1000).toFixed(2)}kΩ` : `${Math.round(ohms)}Ω`);
    const r1 = (rTot * pct) / 100;
    const r2 = rTot - r1;
    customControlHtml = `
      <div class="pot-slider-box">
        <div class="pot-slider-head">
          <span>旋钮位置</span>
          <b id="pot-pct-val">${pct}%</b>
        </div>
        <input id="inp-pot-slider" class="pot-slider" type="range" min="0" max="100" step="1" value="${pct}" />
        <div class="pot-slider-sub" id="pot-res-split">1↔2: ${fmtK(r1)} ｜ 2↔3: ${fmtK(r2)}</div>
      </div>`;
  } else if (spec.kind === 'motor') {
    const pinionTeeth = getMotorPinionTeeth(comp);
    const pinionControlHtml = !isReadOnlyView
      ? pinionTeeth > 0
        ? `
          <div class="insp-input-row" style="margin-top:6px">
            <span>主动齿数 (Z)</span>
            <div style="display:flex;align-items:center;gap:6px">
              <input id="inp-custom-val" type="number" min="${MIN_MOTOR_PINION_TEETH}" max="${MAX_MOTOR_PINION_TEETH}" step="1" value="${pinionTeeth}" style="width:66px" />
              <button id="btn-toggle-pinion" class="tb-btn" style="padding:3px 7px;font-size:11px" title="拆下主动齿轮，切换为光轴直驱">拆下</button>
            </div>
          </div>`
        : `
          <div class="insp-input-row" style="margin-top:6px">
            <span>输出轴模式</span>
            <button id="btn-toggle-pinion" class="tb-btn" style="padding:3px 8px;font-size:11px" title="装回 ${MOTOR_PINION_TEETH} 齿黄铜主动齿轮">光轴 · 装回 ${MOTOR_PINION_TEETH}T</button>
          </div>`
      : `<div class="insp-pot-meta" style="margin-top:4px">${pinionTeeth > 0 ? `主动齿轮：${pinionTeeth} 齿（模数 ${GEAR_MODULE_MM}）` : '输出轴：无齿轮（Ø2mm 光轴直驱）'}</div>`;
    customControlHtml = `
      <button id="btn-toggle-stall" class="tb-btn ${comp.stalled ? 'active' : ''}" style="justify-content:center;width:100%">
        ${comp.stalled ? '🧱 正在模拟堵转（点击松开）' : '🧱 模拟车轮卡死堵转（测过流）'}
      </button>${pinionControlHtml}`;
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
  } else if (spec.kind === 'axle' && !isReadOnlyView) {
    const lenMm = getAxleLengthMm(comp);
    customControlHtml = `
      <div class="insp-input-row">
        <span>车轴长度 (mm)</span>
        <input id="inp-custom-val" type="number" min="${MIN_AXLE_MM}" max="${MAX_AXLE_MM}" step="5" value="${lenMm}" />
      </div>`;
  } else if ((spec.kind === 'chassis' || spec.kind === 'deck') && !isReadOnlyView) {
    const dims = getCarrierDimensions(comp);
    const wMm = Math.round(dims.w / MECH_MM_TO_WORLD);
    const dMm = Math.round(dims.d / MECH_MM_TO_WORLD);
    const isCh = spec.kind === 'chassis';
    const minW = isCh ? MIN_CHASSIS_W_MM : MIN_DECK_W_MM;
    const maxW = isCh ? MAX_CHASSIS_W_MM : MAX_DECK_W_MM;
    const minD = isCh ? MIN_CHASSIS_D_MM : MIN_DECK_D_MM;
    const maxD = isCh ? MAX_CHASSIS_D_MM : MAX_DECK_D_MM;
    customControlHtml = `
      <div class="insp-input-row">
        <span>${isCh ? '底盘长度' : '载板长度'} (mm)</span>
        <input id="inp-custom-w" type="number" min="${minW}" max="${maxW}" step="5" value="${wMm}" />
      </div>
      <div class="insp-input-row">
        <span>${isCh ? '底盘宽度' : '载板宽度'} (mm)</span>
        <input id="inp-custom-d" type="number" min="${minD}" max="${maxD}" step="5" value="${dMm}" />
      </div>
      ${isCh ? '<div class="insp-pot-meta" style="margin-top:2px">轮槽开口、传动窗与离地间隙自动适配元件库驱动轮</div>' : ''}`;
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
    internal: '器件内部直连',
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
                 ? `data-jump-comp="${escapeHtml(c.targetCompUid)}"`
                 : c.wireUid
                   ? `data-jump-wire="${escapeHtml(c.wireUid)}"`
                   : '';
               const targetLabel = c.targetPinName
                 ? `${escapeHtml(c.targetCompName)} · ${escapeHtml(c.targetPinName)}`
                 : escapeHtml(c.targetCompName);
               return `
                 <button class="trace-row-btn ${clickable ? '' : 'is-static'}" ${dataAttr} ${clickable ? 'title="点击跳转聚焦"' : 'disabled'}>
                   <span class="trace-dot" style="background:${c.pinColorHex}"></span>
                   <span class="trace-main">
                     <b>${escapeHtml(c.pinName)}</b>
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
      💥 <b>故障尸检报告：</b>${escapeHtml(tel?.burnReason ?? '')}
    </div>
    ${
      spec.pins.length > 0
        ? `<div class="meter-grid">
            <div class="meter-card"><div class="meter-k">${voltageLabel}</div><div class="meter-v" id="m-v">${(tel?.voltage ?? 0).toFixed(2)} V</div></div>
            <div class="meter-card"><div class="meter-k">实时电流</div><div class="meter-v" id="m-i">${formatCurrent(tel?.current ?? 0)}</div></div>
            <div class="meter-card"><div class="meter-k">消耗功率</div><div class="meter-v" id="m-p">${(tel?.power ?? 0).toFixed(2)} W</div></div>
            <div class="meter-card"><div class="meter-k">实时温度</div><div class="meter-v" id="m-t">${(tel?.temperature ?? 25).toFixed(0)} °C</div></div>
            ${spec.kind === 'piezo' ? `<div class="meter-card"><div class="meter-k">音频频率</div><div class="meter-v" id="m-freq">${tel?.buzzerFrequency ? `${Math.round(tel.buzzerFrequency)} Hz` : '静音'}</div></div>` : ''}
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
                  <div class="insp-input-row">
                    <label for="inp-exact-elevation">离桌高度 Y</label>
                    <input id="inp-exact-elevation" type="number" min="0" max="${MAX_COMPONENT_ELEVATION}" step="0.0001"
                      value="${Number(cb.getElevation(comp).toFixed(4))}" />
                  </div>
                  ${assembly ? `<button id="btn-move-assembly" class="tb-btn ${assembly.active ? 'active' : ''}"
                    type="button" aria-pressed="${assembly.active}"
                    title="${assembly.active ? '恢复单件拖动，可拖离拆开' : '拖动组内任一零件，即可移动整组'}">移动整组（${assembly.count} 件）</button>` : ''}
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
  document.getElementById('btn-toggle-sw')?.addEventListener('click', () => cb.onToggleSwitch(comp));
  const btnTact = document.getElementById('btn-press-tact');
  if (btnTact && cb.onSetButtonPressed) {
    btnTact.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || !ev.isPrimary) return;
      ev.preventDefault();
      cb.onSetButtonPressed?.(comp, true);
      btnTact.classList.toggle('run-btn', comp.switchClosed === true);
      const listeners = new AbortController();
      const release = (event: Event) => {
        if (event instanceof PointerEvent && event.pointerId !== ev.pointerId) return;
        listeners.abort();
        cb.onSetButtonPressed?.(comp, false);
        btnTact.classList.toggle('run-btn', comp.switchClosed === true);
      };
      const options = { signal: listeners.signal };
      window.addEventListener('pointerup', release, options);
      window.addEventListener('pointercancel', release, options);
      window.addEventListener('blur', release, options);
    });
  }
  const potSlider = document.getElementById('inp-pot-slider') as HTMLInputElement | null;
  if (potSlider) {
    let potUndoRecorded = false;
    const rTot = spec.resistance ?? 10000;
    const fmtK = (ohms: number) => (ohms >= 1000 ? `${(ohms / 1000).toFixed(2)}kΩ` : `${Math.round(ohms)}Ω`);
    potSlider.addEventListener('input', () => {
      const val = Math.max(0, Math.min(100, Math.round(Number(potSlider.value))));
      const pctEl = document.getElementById('pot-pct-val');
      const splitEl = document.getElementById('pot-res-split');
      if (pctEl) pctEl.textContent = `${val}%`;
      if (splitEl) {
        const r1 = (rTot * val) / 100;
        splitEl.textContent = `1↔2: ${fmtK(r1)} ｜ 2↔3: ${fmtK(rTot - r1)}`;
      }
      const changed = comp.customValue !== val;
      cb.onChangeCustomValue(comp, val, !potUndoRecorded);
      if (changed) potUndoRecorded = true;
    });
    potSlider.addEventListener('change', () => {
      potUndoRecorded = false;
    });
  }
  const ldrSlider = document.getElementById('inp-ldr-slider') as HTMLInputElement | null;
  if (ldrSlider) {
    let ldrUndoRecorded = false;
    ldrSlider.addEventListener('input', () => {
      const val = Math.max(0, Math.min(100, Math.round(Number(ldrSlider.value))));
      const { icon, fmtR } = formatLdrMeta(val);
      const pctEl = document.getElementById('ldr-pct-val');
      const resEl = document.getElementById('ldr-res-val');
      if (pctEl) pctEl.textContent = `${icon} ${val}%`;
      if (resEl) resEl.textContent = `当前等效阻值：${fmtR}（暗态 100kΩ → 强光 1kΩ）`;
      const changed = comp.customValue !== val;
      cb.onChangeCustomValue(comp, val, !ldrUndoRecorded);
      if (changed) ldrUndoRecorded = true;
    });
    ldrSlider.addEventListener('change', () => {
      ldrUndoRecorded = false;
    });
  }
  inspContent.querySelectorAll<HTMLButtonElement>('[data-dpdt-pos]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pos = Number(btn.dataset.dpdtPos);
      if (Number.isFinite(pos)) cb.onChangeCustomValue(comp, pos);
    });
  });
  inspContent.querySelectorAll<HTMLButtonElement>('[data-rf-ch]').forEach((btn) => {
    const ch = Number(btn.dataset.rfCh);
    if (!Number.isFinite(ch)) return;
    btn.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || !ev.isPrimary) return;
      ev.preventDefault();
      cb.onSetRfChannelPressed(comp, ch, true);
      const listeners = new AbortController();
      const release = (event: Event) => {
        if (event instanceof PointerEvent && event.pointerId !== ev.pointerId) return;
        listeners.abort();
        cb.onSetRfChannelPressed(comp, ch, false);
      };
      const options = { signal: listeners.signal };
      window.addEventListener('pointerup', release, options);
      window.addEventListener('pointercancel', release, options);
      window.addEventListener('blur', release, options);
    });
  });
  inspContent.querySelectorAll<HTMLButtonElement>('[data-rf-latch]').forEach((btn) => {
    const ch = Number(btn.dataset.rfLatch);
    if (!Number.isFinite(ch)) return;
    btn.addEventListener('click', () => {
      const cur = Math.round(comp.customValue ?? 0) & 0x0f;
      cb.onChangeCustomValue(comp, cur ^ (1 << ch), false);
    });
  });
  document.getElementById('btn-rf-clear')?.addEventListener('click', () => {
    cb.onChangeCustomValue(comp, 0, false);
  });
  document.getElementById('btn-mcu-edit')?.addEventListener('click', () => cb.onOpenMcuEditor?.(comp));
  document.getElementById('btn-mcu-reset')?.addEventListener('click', () => cb.onResetMcu?.(comp));
  document.getElementById('btn-toggle-stall')?.addEventListener('click', () => cb.onToggleStall(comp));
  document.getElementById('btn-toggle-pinion')?.addEventListener('click', () => {
    const cur = getMotorPinionTeeth(comp);
    cb.onChangeCustomValue(comp, cur > 0 ? 0 : MOTOR_PINION_TEETH);
  });
  document.getElementById('inp-custom-val')?.addEventListener('change', (ev) => {
    const inp = ev.target as HTMLInputElement;
    const raw = Number(inp.value);
    if (!Number.isFinite(raw) || raw <= 0) {
      const fallback =
        spec.kind === 'battery'
          ? (comp.customValue ?? spec.voltage ?? 7.4)
          : spec.kind === 'gear'
            ? getGearTeeth(comp)
            : spec.kind === 'axle'
              ? Math.round(comp.customValue ?? 125)
              : spec.kind === 'motor'
                ? getMotorPinionTeeth(comp)
                : (comp.customValue ?? spec.resistance ?? 220);
      inp.value = String(fallback);
      return;
    }
    const min =
      spec.kind === 'battery'
        ? 0.5
        : spec.kind === 'gear'
          ? MIN_GEAR_TEETH
          : spec.kind === 'axle'
            ? MIN_AXLE_MM
            : spec.kind === 'motor'
              ? MIN_MOTOR_PINION_TEETH
              : 1;
    const max =
      spec.kind === 'battery'
        ? 24
        : spec.kind === 'gear'
          ? MAX_GEAR_TEETH
          : spec.kind === 'axle'
            ? MAX_AXLE_MM
            : spec.kind === 'motor'
              ? MAX_MOTOR_PINION_TEETH
              : 100000;
    const clamped =
      spec.kind === 'gear' || spec.kind === 'axle' || spec.kind === 'motor'
        ? Math.max(min, Math.min(max, Math.round(raw)))
        : Math.max(min, Math.min(max, raw));
    if (clamped !== raw) inp.value = String(clamped);
    cb.onChangeCustomValue(comp, clamped);
  });
  const inpCustomW = document.getElementById('inp-custom-w') as HTMLInputElement | null;
  const inpCustomD = document.getElementById('inp-custom-d') as HTMLInputElement | null;
  if (inpCustomW && inpCustomD && (spec.kind === 'chassis' || spec.kind === 'deck')) {
    const isCh = spec.kind === 'chassis';
    const minW = isCh ? MIN_CHASSIS_W_MM : MIN_DECK_W_MM;
    const maxW = isCh ? MAX_CHASSIS_W_MM : MAX_DECK_W_MM;
    const minD = isCh ? MIN_CHASSIS_D_MM : MIN_DECK_D_MM;
    const maxD = isCh ? MAX_CHASSIS_D_MM : MAX_DECK_D_MM;
    const commitSize = () => {
      const rw = Number(inpCustomW.value);
      const rd = Number(inpCustomD.value);
      if (!Number.isFinite(rw) || !Number.isFinite(rd)) return;
      const cw = Math.max(minW, Math.min(maxW, Math.round(rw)));
      const cd = Math.max(minD, Math.min(maxD, Math.round(rd)));
      if (cw !== rw) inpCustomW.value = String(cw);
      if (cd !== rd) inpCustomD.value = String(cd);
      cb.onChangeCustomSize?.(comp, cw * MECH_MM_TO_WORLD, cd * MECH_MM_TO_WORLD);
    };
    inpCustomW.addEventListener('change', commitSize);
    inpCustomD.addEventListener('change', commitSize);
  }
  document.getElementById('btn-rot-sel')?.addEventListener('click', () => cb.onRotateSelected(comp));
  document.getElementById('btn-del-sel')?.addEventListener('click', cb.onDeleteSelected);
  inspContent.querySelector('#btn-move-assembly')?.addEventListener('click', () => cb.onToggleAssemblyMove(comp));
  const elevation = inspContent.querySelector<HTMLInputElement>('#inp-exact-elevation');
  if (elevation) {
    const restoreElevation = () => {
      elevation.value = String(Number(cb.getElevation(comp).toFixed(4)));
    };
    elevation.addEventListener('change', () => {
      cb.onSetExactElevation(comp, elevation.valueAsNumber);
      restoreElevation();
    });
    elevation.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') restoreElevation();
      else if (event.key !== 'Enter') return;
      event.preventDefault();
      elevation.blur();
    });
  }
  inspContent.querySelectorAll<HTMLButtonElement>('[data-set-layer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.setLayer);
      if (!Number.isNaN(idx)) cb.onChangeElevation(comp, idx * LAYER_HEIGHT);
    });
  });
}

export function updateInspectorLiveNumbers(
  inspContent: HTMLElement,
  selectedCompUid: string | null,
  selectedWireUid: string | null,
  simResult: SimFrameResult
) {
  const setTextIfChanged = (el: Element | null, txt: string) => {
    if (el && el.textContent !== txt) el.textContent = txt;
  };
  const setHtmlIfChanged = (el: HTMLElement | null, html: string) => {
    if (!el || el.dataset.lastHtml === html) return;
    el.dataset.lastHtml = html;
    el.innerHTML = html;
  };

  if (selectedWireUid) {
    const wt = simResult.wires[selectedWireUid];
    if (wt) {
      setTextIfChanged(document.getElementById('m-wire-i'), formatCurrent(wt.current));
      setTextIfChanged(document.getElementById('m-wire-v'), `${wt.voltage.toFixed(2)} V`);
      setTextIfChanged(document.getElementById('m-wire-t'), `${wt.temperature.toFixed(0)} °C`);
      const elH = document.getElementById('m-wire-health');
      if (elH) {
        const cls = `health-pill ${wt.health}`;
        if (elH.className !== cls) elH.className = cls;
        setTextIfChanged(elH, wt.health === 'burned' ? '💥 已熔断' : wt.health === 'hot' ? '🔥 导线发烫' : '✓ 正常导通');
      }
      const elB = document.getElementById('m-wire-burn');
      if (elB) {
        if (wt.burnReason) {
          if (elB.style.display !== 'block') elB.style.display = 'block';
          setHtmlIfChanged(elB, `💥 <b>故障尸检报告：</b>${escapeHtml(wt.burnReason)}`);
        } else if (elB.style.display !== 'none') {
          elB.style.display = 'none';
        }
      }
    }
    return;
  }
  if (!selectedCompUid) return;
  const tel = simResult.components[selectedCompUid];
  if (!tel) return;

  setTextIfChanged(document.getElementById('m-v'), `${tel.voltage.toFixed(2)} V`);
  setTextIfChanged(document.getElementById('m-i'), formatCurrent(tel.current));
  setTextIfChanged(document.getElementById('m-p'), `${tel.power.toFixed(2)} W`);
  setTextIfChanged(document.getElementById('m-t'), `${tel.temperature.toFixed(0)} °C`);
  setTextIfChanged(document.getElementById('m-freq'), tel.buzzerFrequency ? `${Math.round(tel.buzzerFrequency)} Hz` : '静音');

  const hEl = document.getElementById('m-health');
  if (hEl) {
    const cls = `health-pill ${tel.health}`;
    if (hEl.className !== cls) hEl.className = cls;
    setTextIfChanged(hEl, tel.health === 'burned' ? '💥 已烧毁' : tel.health === 'hot' ? '🔥 过热警告' : '✓ 正常');
  }
  const bEl = document.getElementById('m-burn-box');
  if (bEl) {
    if (tel.burnReason) {
      if (bEl.style.display !== 'block') bEl.style.display = 'block';
      setHtmlIfChanged(bEl, `💥 <b>故障尸检报告：</b>${escapeHtml(tel.burnReason)}`);
    } else if (bEl.style.display !== 'none') {
      bEl.style.display = 'none';
    }
  }
  Object.entries(tel.pinVoltages).forEach(([pid, v]) => {
    setTextIfChanged(inspContent.querySelector(`[data-pin-v="${pid}"]`), `${v.toFixed(2)} V`);
  });

  // Live updates for dynamic device status readouts (diffed before writing innerHTML to avoid 10Hz DOM thrashing!)
  const rfEl = document.getElementById('m-rf-status');
  if (rfEl) {
    const mask = Number(rfEl.dataset.rfMask ?? 0);
    const vMax = Number(rfEl.dataset.rfVmax ?? 6.2);
    setHtmlIfChanged(rfEl, formatRfStatusHtml(tel.voltage, mask, vMax));
  }
  const relayEl = document.getElementById('m-relay-state');
  if (relayEl) setHtmlIfChanged(relayEl, formatRelayStateHtml(Boolean(tel.relayClosed)));
  const l293El = document.getElementById('m-l293d-status');
  if (l293El) setHtmlIfChanged(l293El, formatL293dStatusHtml(tel.pinVoltages));
  const rgbEl = document.getElementById('m-rgb-readout');
  if (rgbEl) setHtmlIfChanged(rgbEl, formatRgbReadoutHtml(tel.rgbBrightness));
  const mcuEl = document.getElementById('m-mcu-status');
  if (mcuEl) setHtmlIfChanged(mcuEl, formatMcuStatusHtml(tel.mcu, simResult.running));
  const mcuResetBtn = document.getElementById('btn-mcu-reset') as HTMLButtonElement | null;
  if (mcuResetBtn) mcuResetBtn.disabled = tel.mcu?.powerState === 'burned';
}

function formatMcuStatusHtml(mcu?: McuComponentTelemetry, simRunning = true): string {
  const badge = formatMcuPowerBadge(mcu, simRunning);
  const resetInfo = mcu && simRunning
    ? `复位 ${mcu.resetCount} 次${mcu.brownoutCount > 0 ? `（欠压 ${mcu.brownoutCount}）` : ''}`
    : simRunning ? '等待上电' : '点击 ▶ 运行上电';
  const lastLog = mcu?.serialLog.length ? mcu.serialLog[mcu.serialLog.length - 1].text : '';
  const errLine = mcu?.runtimeError
    ? `<div class="mcu-insp-serial" style="color:#f87171">⚠️ ${escapeHtml(mcu.runtimeError)}</div>`
    : lastLog
      ? `<div class="mcu-insp-serial">📟 ${escapeHtml(lastLog)}</div>`
      : '';
  return `<div class="mcu-insp-row">
    <span class="mcu-pill ${badge.cls}">${escapeHtml(badge.text)}</span>
    <span style="color:#94a3b8;font-size:11px">${escapeHtml(resetInfo)}</span>
  </div>${errLine}`;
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
      .map((m) => `<div class="sim-alert ${m.cls}">${escapeHtml(m.text)}</div>`)
      .join('');
  };
}
