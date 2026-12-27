import { getMechanicalBaseYAtHub, getMechanicalHubY, isMechanicalJointSeated } from './drivetrain';
import { SimComponentInstance } from './types';

function indexJoints(components: SimComponentInstance[]): Map<string, string[]> {
  const neighbors = new Map<string, string[]>();
  const addNeighbor = (uid: string, neighbor: string) => {
    const list = neighbors.get(uid);
    if (list) list.push(neighbor);
    else neighbors.set(uid, [neighbor]);
  };
  for (const part of components) {
    for (const mate of part.mechanicalMates ?? []) {
      addNeighbor(part.uid, mate);
      addNeighbor(mate, part.uid);
    }
  }
  return neighbors;
}

function collectAssemblyUids(neighbors: Map<string, string[]>, rootUid: string, visited: Set<string>): string[] {
  visited.add(rootUid);
  const queue = [rootUid];
  for (let i = 0; i < queue.length; i++) {
    for (const mate of neighbors.get(queue[i]) ?? []) {
      if (visited.has(mate)) continue;
      visited.add(mate);
      queue.push(mate);
    }
  }
  return queue;
}

export function getMechanicalAssembly(
  components: SimComponentInstance[],
  roots: SimComponentInstance | readonly SimComponentInstance[]
): SimComponentInstance[] {
  const neighbors = indexJoints(components);
  const members = new Set<string>();
  for (const root of 'uid' in roots ? [roots] : roots) {
    if (!members.has(root.uid)) collectAssemblyUids(neighbors, root.uid, members);
  }
  return components.filter((part) => members.has(part.uid));
}

export function connectMechanicalJoint(part: SimComponentInstance, mate: SimComponentInstance): boolean {
  if (part.uid === mate.uid || part.mechanicalMates?.includes(mate.uid) ||
      mate.mechanicalMates?.includes(part.uid) || !isMechanicalJointSeated(part, mate)) return false;
  part.mechanicalMates = [...(part.mechanicalMates ?? []), mate.uid];
  return true;
}

/** Remove broken joints and rest each affected assembly at its lowest supported, coaxial position. */
export function settleReleasedAssemblies(
  components: SimComponentInstance[],
  getSupportedRestY: (part: SimComponentInstance) => number,
  removed?: SimComponentInstance,
  canSettle?: (parts: SimComponentInstance[]) => boolean
): boolean {
  const affected = new Set(removed?.mechanicalMates);
  if (!affected.size && !components.some((part) => part.mechanicalMates?.length)) return false;
  const byUid = new Map(components.map((part) => [part.uid, part]));
  for (const part of components) {
    if (!part.mechanicalMates) continue;
    const valid = part.mechanicalMates.filter((uid) => {
      const mate = byUid.get(uid);
      if (mate && isMechanicalJointSeated(part, mate)) return true;
      affected.add(part.uid);
      if (mate) affected.add(uid);
      return false;
    });
    if (valid.length === part.mechanicalMates.length) continue;
    part.mechanicalMates = valid.length ? valid : undefined;
  }
  if (!affected.size) return false;

  const neighbors = indexJoints(components);
  const visited = new Set<string>();
  for (const uid of affected) {
    if (!byUid.has(uid) || visited.has(uid)) continue;
    const members = collectAssemblyUids(neighbors, uid, visited).map((id) => byUid.get(id)!);
    const restHeights = members.map(getSupportedRestY);
    const originalHeights = members.map((part) => part.y);
    const minSupportedHubY = Math.max(...members.map((part, i) => getMechanicalHubY(part, restHeights[i])));
    const currentMinHubY = Math.min(...members.map((part) => getMechanicalHubY(part)));
    const hubY = Math.min(minSupportedHubY, currentMinHubY);
    if (currentMinHubY - minSupportedHubY <= 1e-4) continue;
    let moved = false;
    for (let i = 0; i < members.length; i++) {
      const part = members[i];
      const currentY = part.y ?? 0;
      const restY = restHeights[i];
      const y = Math.abs(getMechanicalHubY(part, restY) - hubY) < 1e-4
        ? restY
        : getMechanicalBaseYAtHub(part, hubY);
      const targetY = Number(Math.max(restY, y).toFixed(4));
      if (Math.abs(targetY - currentY) <= 1e-4 || targetY > currentY + 1e-4) continue;
      part.y = targetY;
      moved = true;
    }
    if (!moved) continue;
    const stillSeated = members.every((part) => (part.mechanicalMates ?? []).every((mateUid) =>
      isMechanicalJointSeated(part, byUid.get(mateUid)!)
    ));
    if (!stillSeated || (canSettle && !canSettle(members))) {
      members.forEach((part, i) => { part.y = originalHeights[i]; });
      continue;
    }
    for (let i = 0; i < members.length; i++) {
      const part = members[i];
      if (part.motorSnapLift !== undefined) {
        const lift = Number(((part.y ?? 0) - restHeights[i]).toFixed(4));
        part.motorSnapLift = lift > 0 ? lift : undefined;
      }
    }
  }
  return true;
}
