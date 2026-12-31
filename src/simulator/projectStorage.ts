import { getBoardHoleDef } from './breadboard';
import { CATALOG_MAP, MAX_COMPONENT_ELEVATION } from './catalog';
import {
  clampCarrierSizeWorld,
  MAX_AXLE_MM,
  MAX_GEAR_TEETH,
  MAX_MOTOR_PINION_TEETH,
  MIN_AXLE_MM,
  MIN_GEAR_TEETH,
  MIN_MOTOR_PINION_TEETH
} from './drivetrain';
import { connectMechanicalJoint } from './mechanicalAssembly';
import { MCU_MAX_CODE_BYTES } from './mcuEngine';
import {
  endpointsEqual,
  SimComponentInstance,
  SimProjectSnapshot,
  SimWireInstance,
  WireEndpoint
} from './types';
import { getProjectPlacementError } from './workbench';

export const PROJECT_SCHEMA_VERSION = 1;
export const AUTOSAVE_STORAGE_KEY = 'circuit-sim-3d:autosave:v1';

export interface SimProjectFile {
  schemaVersion: number;
  app: 'circuit-sim-3d';
  savedAt: string;
  name?: string;
  components: SimComponentInstance[];
  wires: SimWireInstance[];
}

export type ParseProjectResult =
  | {
      ok: true;
      snapshot: SimProjectSnapshot;
      warnings: string[];
      savedAt?: string;
      name?: string;
    }
  | {
      ok: false;
      error: string;
    };

/** Escape untrusted text before interpolating into innerHTML (prevents XSS from imported JSON files). */
export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function cloneSnapshot(snapshot: SimProjectSnapshot): SimProjectSnapshot {
  return {
    components: snapshot.components.map((c) => ({
      ...c,
      ...(c.mechanicalMates ? { mechanicalMates: [...c.mechanicalMates] } : {}),
      ...(c.customSize ? { customSize: { ...c.customSize } } : {})
    })),
    wires: snapshot.wires.map((w) => ({
      ...w,
      from: { ...w.from },
      to: { ...w.to }
    }))
  };
}

export function serializeProject(snapshot: SimProjectSnapshot, name?: string): string {
  const payload: SimProjectFile = {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    app: 'circuit-sim-3d',
    savedAt: new Date().toISOString(),
    ...(name ? { name } : {}),
    components: snapshot.components.map((c) => {
      const out: SimComponentInstance = {
        uid: c.uid,
        modelId: c.modelId,
        x: Number(c.x.toFixed(4)),
        z: Number(c.z.toFixed(4)),
        rotQuarter: ((Math.round(c.rotQuarter) % 4) + 4) % 4
      };
      if (c.y !== undefined && Math.abs(c.y) > 1e-4) out.y = Number(c.y.toFixed(4));
      if (c.motorSnapLift !== undefined) out.motorSnapLift = Number(c.motorSnapLift.toFixed(4));
      if (c.mechanicalRestY !== undefined) out.mechanicalRestY = Number(c.mechanicalRestY.toFixed(4));
      if (c.mechanicalMates?.length) out.mechanicalMates = c.mechanicalMates;
      if (c.switchClosed !== undefined) out.switchClosed = c.switchClosed;
      if (c.stalled !== undefined) out.stalled = c.stalled;
      if (c.customValue !== undefined && Number.isFinite(c.customValue)) out.customValue = c.customValue;
      if (c.customSize && Number.isFinite(c.customSize.w) && Number.isFinite(c.customSize.d)) {
        out.customSize = {
          w: Number(c.customSize.w.toFixed(4)),
          d: Number(c.customSize.d.toFixed(4))
        };
      }
      if (CATALOG_MAP.get(c.modelId)?.kind === 'mcu') {
        if (typeof c.mcuCode === 'string') {
          out.mcuCode = c.mcuCode.replace(/\r\n?/g, '\n').replace(/\0/g, '').slice(0, MCU_MAX_CODE_BYTES);
        }
        if (typeof c.mcuRev === 'number' && Number.isSafeInteger(c.mcuRev) && c.mcuRev > 0) {
          out.mcuRev = Math.min(1_000_000_000, c.mcuRev);
        }
      }
      return out;
    }),
    wires: snapshot.wires.map((w) => ({
      uid: w.uid,
      from: { ...w.from },
      to: { ...w.to },
      color: w.color
    }))
  };
  return JSON.stringify(payload, null, 2);
}

function sanitizeCustomValForKind(kind: string, raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  switch (kind) {
    case 'battery':
      return Math.max(0.5, Math.min(48, raw));
    case 'resistor':
      return Math.max(1, Math.min(1e7, raw));
    case 'potentiometer':
    case 'ldr':
      return Math.max(0, Math.min(100, Math.round(raw)));
    case 'dpdt':
      return Math.max(-1, Math.min(1, Math.round(raw)));
    case 'rf_yk04':
      return Math.round(raw) & 0x0f;
    case 'gear':
      return Math.max(MIN_GEAR_TEETH, Math.min(MAX_GEAR_TEETH, Math.round(raw)));
    case 'axle':
      return Math.max(MIN_AXLE_MM, Math.min(MAX_AXLE_MM, Math.round(raw)));
    case 'motor':
      return raw <= 0
        ? 0
        : Math.max(MIN_MOTOR_PINION_TEETH, Math.min(MAX_MOTOR_PINION_TEETH, Math.round(raw)));
    default:
      return undefined;
  }
}

function sanitizeId(raw: unknown, fallbackPrefix: string, used: Set<string>): string {
  const normalized =
    typeof raw === 'string' && raw.trim().length > 0
      ? raw.trim().slice(0, 48).replace(/[^\w-]/g, '_')
      : `${fallbackPrefix}_${used.size + 1}`;
  const base = Object.hasOwn(Object.prototype, normalized) ? `${fallbackPrefix}_${normalized}` : normalized;
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}_${suffix++}`;
  }
  used.add(candidate);
  return candidate;
}

function parseProject(rawJson: string): ParseProjectResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: '文件不是合法的 JSON 格式，请检查文件内容。' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '项目 JSON 根节点必须是对象。' };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion !== undefined) {
    if (typeof obj.schemaVersion !== 'number' || !Number.isInteger(obj.schemaVersion) || obj.schemaVersion < 1) {
      return { ok: false, error: '无效的 schemaVersion 字段。' };
    }
    if (obj.schemaVersion > PROJECT_SCHEMA_VERSION) {
      return {
        ok: false,
        error: `该项目由更新版本导出（schema v${obj.schemaVersion}），当前仅支持至 v${PROJECT_SCHEMA_VERSION}。`
      };
    }
  }

  if (!Array.isArray(obj.components) || !Array.isArray(obj.wires)) {
    return { ok: false, error: '项目缺少 components 或 wires 数组字段。' };
  }

  if (obj.components.length > 500 || obj.wires.length > 1000) {
    return { ok: false, error: '项目元器件或导线数量超出安全上限（最多 500 器件 / 1000 导线）。' };
  }

  const warnings: string[] = [];
  const usedCompUids = new Set<string>();
  const uidRemap = new Map<string, string>();
  const components: SimComponentInstance[] = [];
  const pendingMates = new Map<SimComponentInstance, unknown[]>();

  for (let i = 0; i < obj.components.length; i++) {
    const raw = obj.components[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      warnings.push(`跳过第 ${i + 1} 个无效元器件条目`);
      continue;
    }
    const r = raw as Record<string, unknown>;
    const modelId = typeof r.modelId === 'string' ? r.modelId : '';
    const spec = CATALOG_MAP.get(modelId);
    if (!spec) {
      warnings.push(`跳过未知元器件型号：${modelId || '(空)'}`);
      continue;
    }
    if (typeof r.x !== 'number' || !Number.isFinite(r.x) || typeof r.z !== 'number' || !Number.isFinite(r.z)) {
      warnings.push(`跳过坐标无效的元器件：${spec.shortName}`);
      continue;
    }
    const rawUid = typeof r.uid === 'string' ? r.uid : '';
    const uid = sanitizeId(rawUid, spec.kind, usedCompUids);
    if (rawUid && !uidRemap.has(rawUid)) uidRemap.set(rawUid, uid);

    const rotRaw = typeof r.rotQuarter === 'number' && Number.isFinite(r.rotQuarter) ? Math.round(r.rotQuarter) : 0;
    const comp: SimComponentInstance = {
      uid,
      modelId,
      x: Math.max(-50, Math.min(50, r.x)),
      z: Math.max(-50, Math.min(50, r.z)),
      rotQuarter: ((rotRaw % 4) + 4) % 4
    };
    if (typeof r.y === 'number' && Number.isFinite(r.y)) {
      comp.y = Math.max(0, Math.min(MAX_COMPONENT_ELEVATION, r.y));
    }
    if (spec.kind === 'motor' && typeof r.motorSnapLift === 'number' && Number.isFinite(r.motorSnapLift) &&
        r.motorSnapLift > 0 && r.motorSnapLift <= (comp.y ?? 0)) {
      comp.motorSnapLift = r.motorSnapLift;
    }
    if ((spec.kind === 'axle' || spec.kind === 'gear' || spec.kind === 'motor' || spec.kind === 'wheel') &&
        typeof r.mechanicalRestY === 'number' && Number.isFinite(r.mechanicalRestY) &&
        r.mechanicalRestY >= 0 && r.mechanicalRestY <= MAX_COMPONENT_ELEVATION) {
      comp.mechanicalRestY = r.mechanicalRestY;
    }
    if (typeof r.switchClosed === 'boolean') comp.switchClosed = r.switchClosed;
    if (typeof r.stalled === 'boolean') comp.stalled = r.stalled;
    const cv = sanitizeCustomValForKind(spec.kind, r.customValue);
    if (cv !== undefined) comp.customValue = cv;
    if ((spec.kind === 'chassis' || spec.kind === 'deck') && r.customSize && typeof r.customSize === 'object') {
      const cs = r.customSize as Record<string, unknown>;
      if (typeof cs.w === 'number' && Number.isFinite(cs.w) && typeof cs.d === 'number' && Number.isFinite(cs.d)) {
        comp.customSize = clampCarrierSizeWorld(spec.kind, cs.w, cs.d);
      }
    }
    if (spec.kind === 'mcu') {
      if (r.mcuCode !== undefined) {
        if (typeof r.mcuCode === 'string') {
          const normalized = r.mcuCode.replace(/\r\n?/g, '\n').replace(/\0/g, '');
          if (normalized.length > MCU_MAX_CODE_BYTES) {
            warnings.push(`${uid} 固件源码超过 ${MCU_MAX_CODE_BYTES / 1024}KB 上限，已自动截断`);
            comp.mcuCode = normalized.slice(0, MCU_MAX_CODE_BYTES);
          } else {
            comp.mcuCode = normalized;
          }
        } else {
          warnings.push(`${uid} 包含无效的 mcuCode 字段，已忽略`);
        }
      }
      if (r.mcuRev !== undefined) {
        if (typeof r.mcuRev === 'number' && Number.isSafeInteger(r.mcuRev) && r.mcuRev >= 0 && r.mcuRev <= 1_000_000_000) {
          comp.mcuRev = r.mcuRev;
        } else if (typeof r.mcuRev === 'number' && Number.isFinite(r.mcuRev) && r.mcuRev >= 0) {
          comp.mcuRev = Math.min(1_000_000_000, Math.round(r.mcuRev));
          warnings.push(`${uid} 的 mcuRev 超出安全范围，已钳制为 ${comp.mcuRev}`);
        } else {
          warnings.push(`${uid} 包含无效的 mcuRev 字段，已忽略`);
        }
      }
    }

    if (Array.isArray(r.mechanicalMates)) pendingMates.set(comp, r.mechanicalMates);
    components.push(comp);
  }

  const compByUid = new Map(components.map((c) => [c.uid, c]));
  for (const [part, mates] of pendingMates) {
    for (const raw of new Set(mates)) {
      if (typeof raw !== 'string') continue;
      const mate = compByUid.get(uidRemap.get(raw) ?? raw);
      if (mate) connectMechanicalJoint(part, mate);
    }
  }
  const usedWireUids = new Set<string>();
  const wires: SimWireInstance[] = [];

  const parseEndpoint = (raw: unknown): WireEndpoint | null => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const ep = raw as Record<string, unknown>;
    if (ep.type === 'pin') {
      if (typeof ep.compUid !== 'string' || typeof ep.pinId !== 'string') return null;
      const mappedUid = uidRemap.get(ep.compUid) ?? ep.compUid;
      const comp = compByUid.get(mappedUid);
      if (!comp) return null;
      const spec = CATALOG_MAP.get(comp.modelId);
      if (!spec || !spec.pins.some((p) => p.id === ep.pinId)) return null;
      return { type: 'pin', compUid: mappedUid, pinId: ep.pinId };
    }
    if (ep.type === 'hole') {
      if (typeof ep.boardUid !== 'string' || typeof ep.holeId !== 'string') return null;
      const mappedUid = uidRemap.get(ep.boardUid) ?? ep.boardUid;
      const board = compByUid.get(mappedUid);
      if (!board) return null;
      const spec = CATALOG_MAP.get(board.modelId);
      if (!spec || spec.kind !== 'breadboard') return null;
      if (!getBoardHoleDef(board.modelId, ep.holeId)) return null;
      return { type: 'hole', boardUid: mappedUid, holeId: ep.holeId };
    }
    return null;
  };

  for (let i = 0; i < obj.wires.length; i++) {
    const raw = obj.wires[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      warnings.push(`跳过第 ${i + 1} 条无效导线`);
      continue;
    }
    const r = raw as Record<string, unknown>;
    const from = parseEndpoint(r.from);
    const to = parseEndpoint(r.to);
    if (!from || !to || endpointsEqual(from, to)) {
      warnings.push(`跳过端点失效的导线 #${i + 1}`);
      continue;
    }
    const color =
      typeof r.color === 'number' && Number.isInteger(r.color) && r.color >= 0 && r.color <= 0xffffff
        ? r.color
        : 0xef4444;
    const uid = sanitizeId(r.uid, 'wire', usedWireUids);
    wires.push({ uid, from, to, color });
  }

  return {
    ok: true,
    snapshot: { components, wires },
    warnings,
    savedAt: typeof obj.savedAt === 'string' ? obj.savedAt : undefined,
    name: typeof obj.name === 'string' ? obj.name.slice(0, 80) : undefined
  };
}

export function parseAndValidateProject(rawJson: string): ParseProjectResult {
  const result = parseProject(rawJson);
  if (!result.ok) return result;
  const error = getProjectPlacementError(result.snapshot);
  return error ? { ok: false, error } : result;
}

/** Find the largest usable numeric suffix before generating another UID. */
export function getMaxUidSuffix(components: SimComponentInstance[], wires: SimWireInstance[]): number {
  let maxId = 100;
  const scan = (uid: string) => {
    const m = uid.match(/_(\d+)$/);
    if (m) {
      const n = Number(m[1]);
      if (Number.isSafeInteger(n) && n > maxId) maxId = n;
    }
  };
  components.forEach((c) => scan(c.uid));
  wires.forEach((w) => scan(w.uid));
  return maxId;
}

export function saveAutosave(snapshot: SimProjectSnapshot): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    window.localStorage.setItem(AUTOSAVE_STORAGE_KEY, serializeProject(snapshot, 'autosave'));
    return true;
  } catch {
    return false;
  }
}

export function loadAutosave(): ParseProjectResult | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(AUTOSAVE_STORAGE_KEY);
    if (!raw) return null;
    const result = parseProject(raw);
    if (result.ok) {
      // Recover earlier autosaves with a warning so the user can fix their placements.
      const placementError = getProjectPlacementError(result.snapshot);
      if (placementError) result.warnings.unshift(placementError);
    }
    return result;
  } catch {
    return null;
  }
}

export function clearAutosave(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(AUTOSAVE_STORAGE_KEY);
  } catch {
    // ignore storage errors in restricted browsing modes
  }
}
