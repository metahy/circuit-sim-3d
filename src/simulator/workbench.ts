import { findBreadboardAtXZ, findNearestBoardHole, HOLE_SNAP_RADIUS } from './breadboard';
import { getCatalogItem, getPinWorldXZ, rotateGridOffset, WORKBENCH_HALF_D, WORKBENCH_HALF_W } from './catalog';
import { getAxleWorldLength, getCarrierDimensions, getGearOuterRadius, getGearTeeth } from './drivetrain';
import type { SimComponentInstance, SimProjectSnapshot } from './types';

export function getCompFootprintXZ(
  modelId: string,
  comp: Pick<SimComponentInstance, 'modelId' | 'customValue' | 'customSize'> | undefined,
  x: number,
  z: number,
  rotQuarter: number
): { cx: number; cz: number; w: number; d: number } {
  const spec = getCatalogItem(modelId);
  let { w, d } = spec.size;
  if (spec.kind === 'axle') {
    d = getAxleWorldLength(comp ?? { customValue: undefined });
  } else if (spec.kind === 'gear') {
    d = getGearOuterRadius(getGearTeeth(comp ?? { customValue: undefined })) * 2;
  } else if ((spec.kind === 'chassis' || spec.kind === 'deck') && comp) {
    ({ w, d } = getCarrierDimensions(comp));
  }
  const odd = rotQuarter % 2 !== 0;
  const [offsetX, offsetZ] = spec.bodyCenter
    ? rotateGridOffset(spec.bodyCenter.x, spec.bodyCenter.z, rotQuarter)
    : [0, 0];
  return { cx: x + offsetX, cz: z + offsetZ, w: odd ? d : w, d: odd ? w : d };
}

export function isWithinWorkbench(comp: SimComponentInstance): boolean {
  const { cx, cz, w, d } = getCompFootprintXZ(comp.modelId, comp, comp.x, comp.z, comp.rotQuarter);
  // Allow rounding to four decimal places in exported projects.
  const tolerance = 1e-4;
  return (
    Math.abs(cx) + w * 0.5 <= WORKBENCH_HALF_W + tolerance &&
    Math.abs(cz) + d * 0.5 <= WORKBENCH_HALF_D + tolerance
  );
}

function* placementProblems({ components, wires }: SimProjectSnapshot) {
  const boards = components.filter((comp) => getCatalogItem(comp.modelId).kind === 'breadboard');
  const occupiedHoles = new Map<string, string>();
  for (const comp of components) {
    const spec = getCatalogItem(comp.modelId);
    if (!isWithinWorkbench(comp)) {
      yield { key: `bounds:${comp.uid}`, message: `元器件 ${spec.shortName}（${comp.uid}）超出工作台边界。` };
    }
    for (const pin of spec.pins) {
      const { x, z } = getPinWorldXZ(comp.x, comp.z, comp.rotQuarter, pin.gx, pin.gz);
      const hit = findNearestBoardHole(boards, x, z, HOLE_SNAP_RADIUS, comp.y ?? 0);
      const pinKey = `pin:${comp.uid}:${pin.id}`;
      if (!hit) {
        const underPin = findBreadboardAtXZ(boards, x, z, comp.y ?? 0);
        if (underPin) {
          yield {
            key: `holeless:${underPin.board.uid}:${pinKey}`,
            message: `元器件 ${spec.shortName}（${comp.uid}）的引脚位于面包板无孔区。`
          };
        }
        continue;
      }
      const hole = `${hit.boardUid}:${hit.hole.holeId}`;
      const occupant = occupiedHoles.get(hole);
      if (occupant) {
        yield {
          key: `${hole}:${occupant}:${pinKey}`,
          message: `面包板 ${hit.boardUid} 的 ${hit.hole.holeId} 孔有多个元器件引脚。`
        };
      } else {
        occupiedHoles.set(hole, pinKey);
      }
    }
  }
  for (const wire of wires) {
    for (const end of ['from', 'to'] as const) {
      const endpoint = wire[end];
      if (endpoint.type !== 'hole') continue;
      const { boardUid, holeId } = endpoint;
      const hole = `${boardUid}:${holeId}`;
      const plugKey = `wire:${wire.uid}:${end}`;
      const occupant = occupiedHoles.get(hole);
      if (occupant) {
        yield {
          key: `${hole}:${occupant}:${plugKey}`,
          message: `导线 ${wire.uid} 的插头与面包板 ${boardUid} 的 ${holeId} 孔冲突。`
        };
      } else {
        occupiedHoles.set(hole, plugKey);
      }
    }
  }
}

export function getNewPlacementError(before: SimProjectSnapshot, after: SimProjectSnapshot): string | undefined {
  const problems = placementProblems(after);
  const first = problems.next();
  if (first.done) return;
  const existing = new Set(Array.from(placementProblems(before), ({ key }) => key));
  if (!existing.has(first.value.key)) return first.value.message;
  for (const { key, message } of problems) {
    if (!existing.has(key)) return message;
  }
}

export function getProjectPlacementError(snapshot: SimProjectSnapshot): string | undefined {
  return placementProblems(snapshot).next().value?.message;
}
