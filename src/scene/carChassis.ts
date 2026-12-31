import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { applyCreasedNormals } from './componentAppearance';
import { REAR_DRIVE, STEERING } from './carLayout';
import { shellContours, shellIndices } from './carShellProfile';
import { createRearDifferential, getRearWheelSpeeds } from './carDifferential';

export interface CarChassisRig {
  root: THREE.Group;
  shellGroup: THREE.Group;
  shellHitMeshes: THREE.Object3D[];
  opaqueMeshes: THREE.Mesh[];
  rearWheels: THREE.Group[];
  frontWheelPivots: THREE.Group[];
  frontWheelSpinners: THREE.Group[];
  rearSpurGear: THREE.Group;
  rearDifferential: ReturnType<typeof createRearDifferential>;
  steeringRack: THREE.Group;
  tieRodLeft: THREE.Mesh;
  tieRodRight: THREE.Mesh;
  setShellVisible: (visible: boolean) => void;
  isShellVisible: () => boolean;
  updateMechanics: (dt: number, driveDir: -1 | 0 | 1, steerDir: -1 | 0 | 1) => {
    wheelAngularVel: number;
    leftRearAngularVel: number;
    rightRearAngularVel: number;
    steerAngle: number;
  };
}

function instances(
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  count: number,
  place: (part: THREE.Object3D, index: number) => void
): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  const part = new THREE.Object3D();
  for (let i = 0; i < count; i++) {
    place(part, i);
    part.updateMatrix();
    mesh.setMatrixAt(i, part.matrix);
  }
  return mesh;
}

function axialProfile(profile: [number, number][], segments: number) {
  const points = profile.map(([radius, height]) => new THREE.Vector2(radius, height));
  return new THREE.LatheGeometry(points, segments).rotateX(Math.PI / 2);
}

function createWheelAssets() {
  return {
    tire: axialProfile([
      [0.60, -0.34], [0.68, -0.382], [0.89, -0.375], [0.97, -0.338], [1.025, -0.235],
      [1.025, 0.235], [0.97, 0.338], [0.89, 0.375], [0.68, 0.382], [0.60, 0.34], [0.60, -0.34]
    ], 40),
    rim: axialProfile([
      [0.56, -0.39], [0.64, -0.39], [0.66, -0.365], [0.64, -0.31], [0.615, -0.28], [0.615, 0.28],
      [0.64, 0.31], [0.66, 0.365], [0.64, 0.39], [0.56, 0.39], [0.55, 0.34], [0.55, -0.34], [0.56, -0.39]
    ], 32),
    tread: new THREE.BoxGeometry(0.115, 0.045, 0.25),
    spoke: new RoundedBoxGeometry(0.44, 0.09, 0.075, 2, 0.025),
    hub: axialProfile([
      [0.113, -0.39], [0.188, -0.39], [0.188, -0.329], [0.15, -0.306],
      [0.15, 0.306], [0.188, 0.329], [0.188, 0.39], [0.113, 0.39], [0.113, -0.39]
    ], 24),
    lugs: new THREE.CylinderGeometry(0.026, 0.03, 0.045, 6).rotateX(Math.PI / 2),
    liner: axialProfile([[0.153, -0.305], [0.56, -0.305], [0.56, 0.305], [0.153, 0.305], [0.153, -0.305]], 24),
    tireMat: new THREE.MeshStandardMaterial({ color: 0x1c222b, roughness: 0.86 }),
    treadMat: new THREE.MeshStandardMaterial({ color: 0x252d38, roughness: 0.88 }),
    rimMat: new THREE.MeshStandardMaterial({ color: 0xb6c7d5, roughness: 0.27, metalness: 0.76 }),
    hubMat: new THREE.MeshStandardMaterial({ color: 0x465467, roughness: 0.32, metalness: 0.7 }),
    linerMat: new THREE.MeshStandardMaterial({ color: 0x17222c, roughness: 0.62, metalness: 0.25 })
  };
}

function createSpokedWheel(assets: ReturnType<typeof createWheelAssets>): { pivot: THREE.Group; spinner: THREE.Group } {
  const pivot = new THREE.Group();
  const spinner = new THREE.Group();
  pivot.add(spinner);

  const tire = new THREE.Mesh(assets.tire, assets.tireMat);
  tire.castShadow = tire.receiveShadow = true;
  const tread = instances(assets.tread, assets.treadMat, 56, (part, i) => {
    const side = i % 2 === 0 ? -1 : 1;
    const angle = (Math.floor(i / 2) + side * 0.17) / 28 * Math.PI * 2;
    part.position.set(Math.cos(angle) * 1.031, Math.sin(angle) * 1.031, side * 0.142);
    part.rotation.set(0, 0, angle + Math.PI / 2);
    part.rotateY(side * 0.27);
  });

  const spokes = instances(assets.spoke, assets.rimMat, 10, (part, i) => {
    const angle = i % 5 / 5 * Math.PI * 2;
    part.position.set(Math.cos(angle) * 0.35, Math.sin(angle) * 0.35, i < 5 ? -0.347 : 0.347);
    part.rotation.z = angle + 0.1;
  });
  const spinMarker = new THREE.Color(0x34d6ff);
  spokes.setColorAt(0, spinMarker);
  spokes.setColorAt(5, spinMarker);

  const lugs = instances(assets.lugs, assets.rimMat, 10, (part, i) => {
    const angle = i % 5 / 5 * Math.PI * 2 + Math.PI / 5;
    part.position.set(Math.cos(angle) * 0.152, Math.sin(angle) * 0.152, i < 5 ? -0.406 : 0.406);
  });
  spinner.add(
    tire, tread,
    new THREE.Mesh(assets.rim, assets.rimMat),
    new THREE.Mesh(assets.liner, assets.linerMat),
    spokes, new THREE.Mesh(assets.hub, assets.hubMat), lugs
  );
  return { pivot, spinner };
}

function createRearGear(): THREE.Group {
  const gear = new THREE.Group();
  const nylon = new THREE.MeshStandardMaterial({ color: 0xf3e7cf, roughness: 0.46, metalness: 0.05 });
  const discProfile = [
    [0.116, -0.043], [0.507, -0.043], [0.522, -0.031],
    [0.522, 0.032], [0.507, 0.047], [0.116, 0.047], [0.116, -0.043]
  ];
  const discRaw = new THREE.LatheGeometry(discProfile.map(([r, y]) => new THREE.Vector2(r, y)), 48);
  const body = new THREE.Mesh(applyCreasedNormals(discRaw, Math.PI * 0.22), nylon);
  body.name = 'crown-disc';

  const toothProfile = new THREE.Shape();
  toothProfile.moveTo(-0.038, -0.044);
  toothProfile.lineTo(0.038, -0.044);
  toothProfile.lineTo(0.018, -0.114);
  toothProfile.lineTo(-0.018, -0.114);
  toothProfile.closePath();
  const tooth = new THREE.ExtrudeGeometry(toothProfile, { depth: 0.106, bevelEnabled: false })
    .translate(0, 0, -0.053).rotateY(Math.PI / 2);
  const teeth = instances(tooth, nylon, REAR_DRIVE.crownTeeth, (part, i) => {
    const angle = (i + 0.5) * Math.PI * 2 / REAR_DRIVE.crownTeeth;
    part.position.set(Math.cos(angle) * 0.466, 0, -Math.sin(angle) * 0.466);
    part.rotation.y = angle;
  });
  teeth.name = 'crown-teeth';
  const bushingProfile = [
    [0.116, 0.044], [0.205, 0.044], [0.205, 0.066], [0.183, 0.083],
    [0.135, 0.083], [0.116, 0.073], [0.116, 0.044]
  ];
  const bushingRaw = new THREE.LatheGeometry(bushingProfile.map(([radius, y]) => new THREE.Vector2(radius, y)), 24);
  const bushing = new THREE.Mesh(
    applyCreasedNormals(bushingRaw, Math.PI * 0.22),
    new THREE.MeshStandardMaterial({ color: 0x8a9ba7, roughness: 0.27, metalness: 0.8 })
  );
  const marker = new THREE.Mesh(
    new THREE.PlaneGeometry(0.16, 0.058).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x1375a4 })
  );
  marker.position.set(0.33, 0.048, 0);
  gear.add(body, teeth, bushing, marker);
  return gear;
}

function buildTranslucentShell(): { group: THREE.Group; hitMeshes: THREE.Object3D[] } {
  const group = new THREE.Group();
  const hitMeshes: THREE.Object3D[] = [];
  const contours = shellContours;
  const width = contours[0].length;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(contours.flat(2), 3));
  geometry.setIndex(shellIndices);
  geometry.computeVertexNormals();
  const canopy = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
    color: 0x4ab7d7, roughness: 0.24, metalness: 0.18, transparent: true, opacity: 0.12, depthWrite: false
  }));
  canopy.name = 'rc-car-shell';
  canopy.renderOrder = 2;
  canopy.userData.isShell = true;
  group.add(canopy);
  hitMeshes.push(canopy);

  // Trace the shoulder, skirt, and windshield seams without exposing triangulation.
  const traces: number[] = [];
  for (const col of [0, 1, 2, 4, 5, 6]) {
    for (let i = 1; i < contours.length; i++) traces.push(...contours[i - 1][col], ...contours[i][col]);
  }
  for (const row of [0, 2, 3, 6]) {
    for (let col = 1; col < width; col++) traces.push(...contours[row][col - 1], ...contours[row][col]);
  }
  const traceGeometry = new THREE.BufferGeometry();
  traceGeometry.setAttribute('position', new THREE.Float32BufferAttribute(traces, 3));
  const seams = new THREE.LineSegments(traceGeometry, new THREE.LineBasicMaterial({
    color: 0x8aebff, transparent: true, opacity: 0.62, depthWrite: false
  }));
  seams.renderOrder = 3;
  group.add(seams);

  const wingMat = new THREE.MeshStandardMaterial({ color: 0x293e50, metalness: 0.55, roughness: 0.37 });
  const wing = new THREE.Mesh(new RoundedBoxGeometry(0.65, 0.12, 4.28, 2, 0.05), wingMat);
  wing.position.set(-5.2, 2.76, 0);
  wing.rotation.z = 0.13;
  wing.userData.isShell = true;
  group.add(wing);
  hitMeshes.push(wing);

  const strutGeo = new THREE.BoxGeometry(0.25, 0.46, 0.095);
  for (const z of [-1.63, 1.63]) {
    const strut = new THREE.Mesh(strutGeo, wingMat);
    strut.position.set(-5.12, 2.47, z);
    strut.rotation.z = 0.18;
    group.add(strut);
  }

  return { group, hitMeshes };
}

export function createCarChassis(): CarChassisRig {
  const root = new THREE.Group();

  // Dark anodized mechanical frame rails (Explicitly NO PCB!)
  const frameMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.45,
    metalness: 0.72
  });
  const strutMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.5,
    metalness: 0.65
  });
  const steelMat = new THREE.MeshStandardMaterial({
    color: 0xcbd5e1,
    roughness: 0.25,
    metalness: 0.9
  });
  const insulatorMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.8,
    metalness: 0.1
  });

  // Twin longitudinal chassis rails
  const railGeo = new RoundedBoxGeometry(10.9, 0.22, 0.37, 2, 0.07);
  for (const z of [-2.15, 2.15]) {
    const rail = new THREE.Mesh(railGeo, frameMat);
    rail.position.set(0, 0.66, z);
    rail.castShadow = true;
    rail.receiveShadow = true;
    root.add(rail);
  }

  const railTrim = new THREE.BoxGeometry(8.78, 0.028, 0.018);
  const trimMat = new THREE.MeshBasicMaterial({ color: 0x24778d });
  for (const z of [-2.34, 2.34]) {
    const strip = new THREE.Mesh(railTrim, trimMat);
    strip.position.set(0, 0.65, z);
    root.add(strip);
  }

  // Open skeletal cross-members (hollow air gaps so it clearly looks like a mechanical frame, NOT a PCB)
  const crossXs = [-5.25, -0.33, 0.85, 3.32, 5.25];
  const crossGeo = new THREE.BoxGeometry(0.28, 0.14, 4.45);
  for (const x of crossXs) {
    const cross = new THREE.Mesh(crossGeo, strutMat);
    cross.position.set(x, 0.64, 0);
    cross.receiveShadow = true;
    root.add(cross);
  }
  // Split the motor support across the crankcase bay. The dropped bridge clears the motor saddle.
  const rearSupportX = -3.30;
  for (const side of [-1, 1]) {
    const sideMember = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.14, 1.69), strutMat);
    sideMember.position.set(rearSupportX, 0.64, side * 1.38);
    root.add(sideMember);
  }
  const droppedBridge = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.09, 1.18), strutMat);
  droppedBridge.position.set(rearSupportX, 0.46, 0);
  root.add(droppedBridge);
  const powerShelfGeo = new THREE.BoxGeometry(1.6, 0.075, 0.095);
  for (const z of [-0.07, 0.60]) {
    const bar = new THREE.Mesh(powerShelfGeo, strutMat);
    bar.position.set(-1.05, 0.6825, z);
    root.add(bar);
  }

  const fastenerGeo = new THREE.CylinderGeometry(0.055, 0.065, 0.035, 6);
  root.add(instances(fastenerGeo, steelMat, crossXs.length * 2, (part, i) => {
    part.position.set(crossXs[i % crossXs.length], 0.788, i < crossXs.length ? -2.15 : 2.15);
  }));

  // Two slender inner support bars for mounting individual component cradles
  const innerBarGeo = new THREE.BoxGeometry(9.6, 0.1, 0.14);
  for (const z of [-0.95, 0.95]) {
    const bar = new THREE.Mesh(innerBarGeo, strutMat);
    bar.position.set(0, 0.65, z);
    root.add(bar);
  }

  // Front & rear shock bumpers
  const bumperGeo = new RoundedBoxGeometry(0.43, 0.41, 4.82, 2, 0.11);
  const frontBumper = new THREE.Mesh(bumperGeo, insulatorMat);
  frontBumper.position.set(5.55, 0.78, 0);
  root.add(frontBumper);
  const rearBumper = new THREE.Mesh(bumperGeo, insulatorMat);
  rearBumper.position.set(-5.55, 0.78, 0);
  root.add(rearBumper);

  // Rear axle bearing blocks
  const bearingProfile = new THREE.Shape();
  bearingProfile.moveTo(-0.225, -0.28);
  bearingProfile.lineTo(0.225, -0.28);
  bearingProfile.lineTo(0.225, 0.28);
  bearingProfile.lineTo(-0.225, 0.28);
  bearingProfile.closePath();
  const axleOpening = new THREE.Path();
  axleOpening.absarc(0, REAR_DRIVE.axleY - 0.92, 0.116, 0, Math.PI * 2, true);
  bearingProfile.holes.push(axleOpening);
  const bearingGeo = new THREE.ExtrudeGeometry(bearingProfile, { depth: 0.38, bevelEnabled: false })
    .translate(0, 0, -0.19);
  for (const z of [-2.15, 2.15]) {
    const bearing = new THREE.Mesh(bearingGeo, frameMat);
    bearing.position.set(REAR_DRIVE.axleX, 0.92, z);
    root.add(bearing);
  }

  // The crown wheel drives the cage, and the two half-shafts turn independently.
  const rearDifferential = createRearDifferential(steelMat);
  const rearSpurGearMount = new THREE.Group();
  rearSpurGearMount.position.z = REAR_DRIVE.crownZ;
  rearSpurGearMount.rotation.x = Math.PI / 2;
  const rearSpurGear = createRearGear();
  rearSpurGearMount.add(rearSpurGear);
  rearDifferential.carrier.add(rearSpurGearMount);
  root.add(rearDifferential.root);

  const wheelAssets = createWheelAssets();

  // Rear wheels
  const rearWheels: THREE.Group[] = [];
  for (const z of [-REAR_DRIVE.halfTrack, REAR_DRIVE.halfTrack]) {
    const { pivot, spinner } = createSpokedWheel(wheelAssets);
    pivot.position.set(REAR_DRIVE.axleX, REAR_DRIVE.axleY, z);
    root.add(pivot);
    rearWheels.push(spinner);
  }

  // Front axle beam + steering knuckles
  const frontBeam = new THREE.Mesh(new RoundedBoxGeometry(0.32, 0.24, 5.48, 1, 0.038), frameMat);
  frontBeam.position.set(4.73, 0.92, 0);
  root.add(frontBeam);
  const kingpinBearingGeo = new THREE.LatheGeometry([
    new THREE.Vector2(0.077, -0.07), new THREE.Vector2(0.115, -0.07),
    new THREE.Vector2(0.115, 0.07), new THREE.Vector2(0.077, 0.07), new THREE.Vector2(0.077, -0.07)
  ], 24);
  for (const side of [-1, 1]) {
    const bearing = new THREE.Mesh(kingpinBearingGeo, strutMat);
    bearing.position.set(4.65, 0.86, side * 2.85);
    root.add(bearing);
  }

  // Steering rack bar driven by M2 steering motor
  const steeringRack = new THREE.Group();
  steeringRack.position.set(STEERING.rackX, STEERING.rackY, 0);
  const rackBar = new THREE.Mesh(new THREE.BoxGeometry(0.093, 0.14, 2.3), steelMat);
  steeringRack.add(rackBar);
  // Rack teeth
  const rackTooth = new THREE.Shape();
  rackTooth.moveTo(-0.044, -0.026);
  rackTooth.lineTo(0.022, -0.056);
  rackTooth.lineTo(0.022, 0.056);
  rackTooth.lineTo(-0.044, 0.026);
  rackTooth.closePath();
  const rackToothGeo = new THREE.ExtrudeGeometry(rackTooth, { depth: 0.13, bevelEnabled: false })
    .translate(0, 0, -0.065).rotateX(-Math.PI / 2);
  const rackToothMat = new THREE.MeshStandardMaterial({ color: 0xa5b3bd, metalness: 0.76, roughness: 0.34 });
  steeringRack.add(instances(rackToothGeo, rackToothMat, 11, (part, i) => {
    part.position.set(-0.061, 0, (i - 5) * STEERING.pitchRadius * Math.PI / 3);
  }));
  const rackBallGeo = new THREE.SphereGeometry(0.054, 12, 10);
  const rackStudGeo = new THREE.CylinderGeometry(0.025, 0.025, 0.114, 10).rotateX(Math.PI / 2);
  const rackPostGeo = new THREE.CylinderGeometry(0.025, 0.025, 0.088, 10);
  const rackJointZ = 1.232;
  const rackJointHeight = 0.06;
  for (const side of [-1, 1]) {
    const stud = new THREE.Mesh(rackStudGeo, steelMat);
    stud.position.set(0, -0.007, side * 1.196);
    const post = new THREE.Mesh(rackPostGeo, steelMat);
    post.position.set(0, 0.025, side * rackJointZ);
    const joint = new THREE.Mesh(rackBallGeo, steelMat);
    joint.position.set(0, rackJointHeight, side * rackJointZ);
    steeringRack.add(stud, post, joint);
  }
  root.add(steeringRack);

  // Front steering knuckles + wheels
  const frontWheelPivots: THREE.Group[] = [];
  const frontWheelSpinners: THREE.Group[] = [];
  const steeringArms: THREE.Vector3[] = [];
  const armGeo = new RoundedBoxGeometry(0.268, 0.064, 0.084, 1, 0.027);
  const rodBallGeo = new THREE.SphereGeometry(0.058, 12, 10);
  const armStudGeo = new THREE.CylinderGeometry(0.028, 0.032, 0.074, 10);
  for (const side of [-1, 1]) {
    const { pivot, spinner } = createSpokedWheel(wheelAssets);
    pivot.position.set(STEERING.axleX, 1.05, side * 2.85);
    spinner.position.z = side * 0.57;
    const kingpin = new THREE.Mesh(new THREE.CylinderGeometry(0.074, 0.074, 0.25, 16), steelMat);
    const spindle = new THREE.Mesh(new THREE.CylinderGeometry(0.106, 0.106, 0.52, 16).rotateX(Math.PI / 2), steelMat);
    spindle.position.z = side * 0.313;
    const joint = new THREE.Vector3(-0.235, 0.106, -side * 0.18);
    const arm = new THREE.Mesh(armGeo, steelMat);
    arm.position.set(joint.x * 0.44, joint.y - 0.07, joint.z * 0.44);
    arm.rotation.y = Math.atan2(-joint.z, joint.x);
    const stud = new THREE.Mesh(armStudGeo, steelMat);
    stud.position.copy(joint);
    stud.position.y -= 0.045;
    const rodBall = new THREE.Mesh(rodBallGeo, steelMat);
    rodBall.position.copy(joint);
    steeringArms.push(joint);
    pivot.add(kingpin, spindle, arm, stud, rodBall);
    root.add(pivot);
    frontWheelPivots.push(pivot);
    frontWheelSpinners.push(spinner);
  }

  // Steel tie rods with hex adjusters, locknuts and flattened ends.
  const leftPivot = frontWheelPivots[0].position;
  const leftArm = steeringArms[0];
  const armLength = Math.hypot(leftArm.x, leftArm.z);
  const tieRodSpan = Math.hypot(leftPivot.x + leftArm.x - STEERING.rackX, leftPivot.z + leftArm.z + rackJointZ);
  const jointHeightDifference = leftPivot.y + leftArm.y - STEERING.rackY - rackJointHeight;
  const rodGeo = new THREE.CylinderGeometry(0.045, 0.045, Math.hypot(tieRodSpan, jointHeightDifference) - 0.164, 10);
  rodGeo.rotateX(Math.PI / 2);
  const rodPieces = [new THREE.CylinderGeometry(0.059, 0.059, 0.31, 6).rotateX(Math.PI / 2)];
  for (const side of [-1, 1]) {
    rodPieces.push(new THREE.CylinderGeometry(0.064, 0.064, 0.062, 6).rotateX(Math.PI / 2).translate(0, 0, side * 0.19));
  }
  const adjusterGeo = mergeGeometries(rodPieces)!;
  for (const part of rodPieces) part.dispose();
  function buildTieRod(z: number) {
    const rod = new THREE.Mesh(rodGeo, steelMat);
    rod.position.set(4.32, 0.92, z);
    rod.add(new THREE.Mesh(adjusterGeo, strutMat));
    root.add(rod);
    return rod;
  }
  const tieRodLeft = buildTieRod(-1.85);
  const tieRodRight = buildTieRod(1.85);
  const tieRods = [tieRodLeft, tieRodRight];
  const socketProfile = [
    [0.062, -0.021], [0.073, -0.021], [0.077, -0.014], [0.077, 0.014],
    [0.073, 0.021], [0.062, 0.021], [0.062, -0.021]
  ];
  const sockets = new THREE.InstancedMesh(
    new THREE.LatheGeometry(socketProfile.map(([r, y]) => new THREE.Vector2(r, y)), 16), strutMat, 4
  );
  sockets.name = 'steering-link-sockets';
  sockets.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  root.add(sockets);
  const jointLocal = new THREE.Vector3();
  const rackEnd = new THREE.Vector3();
  const rodVector = new THREE.Vector3();
  const rodAxis = new THREE.Vector3(0, 0, 1);
  const socketMatrix = new THREE.Matrix4();

  function updateSteeringLinkage(rackShift: number) {
    let totalAngle = 0;
    for (let i = 0; i < tieRods.length; i++) {
      const side = i === 0 ? -1 : 1;
      const rod = tieRods[i];
      const pivot = frontWheelPivots[i];
      const arm = steeringArms[i];
      rackEnd.set(STEERING.rackX, STEERING.rackY + rackJointHeight, side * rackJointZ + rackShift);
      // The outer joint lies on the steering arm's circle and the fixed-length tie rod's circle.
      const dx = rackEnd.x - pivot.position.x;
      const dz = rackEnd.z - pivot.position.z;
      const distance = Math.hypot(dx, dz);
      const cosine = (armLength ** 2 + distance ** 2 - tieRodSpan ** 2) / (2 * armLength * distance);
      const jointDirection = Math.atan2(dz, dx) - side * Math.acos(THREE.MathUtils.clamp(cosine, -1, 1));
      const angle = THREE.MathUtils.euclideanModulo(Math.atan2(arm.z, arm.x) - jointDirection + Math.PI, 2 * Math.PI) - Math.PI;
      pivot.rotation.y = rackShift === 0 ? 0 : angle;
      totalAngle += pivot.rotation.y;
      jointLocal.copy(arm).applyAxisAngle(THREE.Object3D.DEFAULT_UP, pivot.rotation.y).add(pivot.position);
      rodVector.subVectors(jointLocal, rackEnd);
      rod.position.copy(rackEnd).addScaledVector(rodVector, 0.5);
      rod.quaternion.setFromUnitVectors(rodAxis, rodVector.normalize());
      sockets.setMatrixAt(i * 2, socketMatrix.makeTranslation(rackEnd.x, rackEnd.y, rackEnd.z));
      sockets.setMatrixAt(i * 2 + 1, socketMatrix.makeTranslation(jointLocal.x, jointLocal.y, jointLocal.z));
    }
    sockets.instanceMatrix.needsUpdate = true;
    sockets.computeBoundingSphere();
    return totalAngle / tieRods.length;
  }
  let meanSteerAngle = updateSteeringLinkage(0);

  const opaqueMeshes: THREE.Mesh[] = [];
  root.traverse((part) => {
    if (part instanceof THREE.Mesh) opaqueMeshes.push(part);
  });

  // Build semi-transparent clickable shell
  const { group: shellGroup, hitMeshes: shellHitMeshes } = buildTranslucentShell();
  root.add(shellGroup);

  let shellVisible = true;
  let wheelAngularVel = 0;
  let steerAngle = 0;

  return {
    root,
    shellGroup,
    shellHitMeshes,
    opaqueMeshes,
    rearWheels,
    frontWheelPivots,
    frontWheelSpinners,
    rearSpurGear,
    rearDifferential,
    steeringRack,
    tieRodLeft,
    tieRodRight,
    setShellVisible(visible: boolean) {
      shellVisible = visible;
      shellGroup.visible = visible;
    },
    isShellVisible() {
      return shellVisible;
    },
    updateMechanics(dt: number, driveDir: -1 | 0 | 1, steerDir: -1 | 0 | 1) {
      // Smooth realistic wheel acceleration/deceleration (car stays stationary in place!)
      const targetVel = driveDir * 9.5;
      const accelRate = driveDir !== 0 ? 7.5 : 4.2;
      wheelAngularVel += (targetVel - wheelAngularVel) * Math.min(1, dt * accelRate);
      if (Math.abs(wheelAngularVel) < 0.01 && driveDir === 0) wheelAngularVel = 0;

      // Smooth front wheel steering with spring return to center
      // Left (steerDir = -1): wheel nose turns toward -Z -> rotation.y positive!
      // Right (steerDir = +1): wheel nose turns toward +Z -> rotation.y negative!
      const targetSteer = -steerDir * 0.44; // ±25 degrees
      const steerRate = steerDir !== 0 ? 11.0 : 8.5;
      const previousSteerAngle = steerAngle;
      steerAngle += (targetSteer - steerAngle) * Math.min(1, dt * steerRate);
      if (steerDir === 0 && Math.abs(steerAngle) < 1e-5) steerAngle = 0;

      if (previousSteerAngle !== steerAngle) {
        const rackShift = steerAngle * STEERING.rackTravelPerRadian;
        steeringRack.position.z = rackShift;
        meanSteerAngle = updateSteeringLinkage(rackShift);
      }

      const rearSpeeds = getRearWheelSpeeds(wheelAngularVel, meanSteerAngle);
      if (wheelAngularVel !== 0) {
        const leftAngle = -rearSpeeds.left * dt;
        const rightAngle = -rearSpeeds.right * dt;
        rearWheels[0].rotation.z += leftAngle;
        rearWheels[1].rotation.z += rightAngle;
        rearDifferential.rotate(-wheelAngularVel * dt, leftAngle, rightAngle);
      }
      return {
        wheelAngularVel, steerAngle,
        leftRearAngularVel: rearSpeeds.left,
        rightRearAngularVel: rearSpeeds.right
      };
    }
  };
}
