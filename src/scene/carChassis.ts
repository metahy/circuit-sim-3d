import * as THREE from 'three';

export interface CarChassisRig {
  root: THREE.Group;
  shellGroup: THREE.Group;
  shellHitMeshes: THREE.Object3D[];
  rearWheels: THREE.Group[];
  frontWheelPivots: THREE.Group[];
  frontWheelSpinners: THREE.Group[];
  rearSpurGear: THREE.Group;
  steeringRack: THREE.Group;
  tieRodLeft: THREE.Mesh;
  tieRodRight: THREE.Mesh;
  setShellVisible: (visible: boolean) => void;
  isShellVisible: () => boolean;
  updateMechanics: (dt: number, driveDir: -1 | 0 | 1, steerDir: -1 | 0 | 1) => {
    wheelAngularVel: number;
    steerAngle: number;
  };
}

function createSpokedWheel(): { pivot: THREE.Group; spinner: THREE.Group } {
  const pivot = new THREE.Group();
  const spinner = new THREE.Group();
  pivot.add(spinner);

  // Rubber tire with tread ribs
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0x161b22,
    roughness: 0.88,
    metalness: 0.05
  });
  const tireGeo = new THREE.CylinderGeometry(1.05, 1.05, 0.78, 32);
  tireGeo.rotateX(Math.PI / 2);
  const tire = new THREE.Mesh(tireGeo, tireMat);
  tire.castShadow = true;
  tire.receiveShadow = true;
  spinner.add(tire);

  // Tire tread blocks (make rotation super obvious!)
  const treadMat = new THREE.MeshStandardMaterial({
    color: 0x222a36,
    roughness: 0.92
  });
  const treadGeo = new THREE.BoxGeometry(0.14, 0.08, 0.74);
  for (let i = 0; i < 18; i++) {
    const angle = (i / 18) * Math.PI * 2;
    const tread = new THREE.Mesh(treadGeo, treadMat);
    tread.position.set(Math.cos(angle) * 1.05, Math.sin(angle) * 1.05, 0);
    tread.rotation.z = angle + Math.PI / 2;
    spinner.add(tread);
  }

  // Rim barrel
  const rimMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    roughness: 0.3,
    metalness: 0.82
  });
  const rimGeo = new THREE.CylinderGeometry(0.64, 0.64, 0.81, 24);
  rimGeo.rotateX(Math.PI / 2);
  const rim = new THREE.Mesh(rimGeo, rimMat);
  spinner.add(rim);

  // Inner dark cavity
  const innerMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.6
  });
  const innerGeo = new THREE.CylinderGeometry(0.55, 0.55, 0.82, 20);
  innerGeo.rotateX(Math.PI / 2);
  spinner.add(new THREE.Mesh(innerGeo, innerMat));

  // 5-spoke wheel star (one spoke accented yellow-orange so spin direction is unmistakable)
  const spokeGeo = new THREE.BoxGeometry(0.11, 1.08, 0.84);
  for (let i = 0; i < 5; i++) {
    const mat =
      i === 0
        ? new THREE.MeshStandardMaterial({
            color: 0x38bdf8,
            roughness: 0.25,
            metalness: 0.7,
            emissive: 0x0284c7,
            emissiveIntensity: 0.25
          })
        : rimMat;
    const spoke = new THREE.Mesh(spokeGeo, mat);
    spoke.rotation.z = (i / 5) * Math.PI;
    spinner.add(spoke);
  }

  // Center hubcap nut
  const hubMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    roughness: 0.3,
    metalness: 0.85
  });
  const hubGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.88, 6);
  hubGeo.rotateX(Math.PI / 2);
  spinner.add(new THREE.Mesh(hubGeo, hubMat));

  return { pivot, spinner };
}

function createGearMesh(
  radius: number,
  thickness: number,
  teeth: number,
  color: number,
  metalness = 0.2
): THREE.Group {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({
    color,
    roughness: 0.4,
    metalness
  });

  const body = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, thickness, 24), mat);
  g.add(body);

  const toothGeo = new THREE.BoxGeometry(radius * 0.18, thickness * 0.96, radius * 0.22);
  for (let i = 0; i < teeth; i++) {
    const a = (i / teeth) * Math.PI * 2;
    const tooth = new THREE.Mesh(toothGeo, mat);
    tooth.position.set(Math.cos(a) * (radius + radius * 0.07), 0, Math.sin(a) * (radius + radius * 0.07));
    tooth.rotation.y = -a;
    g.add(tooth);
  }

  // Visual marker bar on gear face so rotation is crisp
  const marker = new THREE.Mesh(
    new THREE.BoxGeometry(radius * 1.4, thickness + 0.02, radius * 0.14),
    new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.4 })
  );
  g.add(marker);
  return g;
}

function buildTranslucentShell(): { group: THREE.Group; hitMeshes: THREE.Object3D[] } {
  const group = new THREE.Group();
  const hitMeshes: THREE.Object3D[] = [];

  // Create sleek RC car side silhouette extruded along Z
  const shape = new THREE.Shape();
  shape.moveTo(-5.85, 0.95);
  shape.lineTo(-5.7, 2.2);    // rear bumper up
  shape.lineTo(-4.6, 2.75);   // rear deck
  shape.lineTo(-3.1, 4.18);   // rear windshield slope (clears lowered flying wires at Y~3.45!)
  shape.lineTo(1.35, 4.32);   // sleek roof line
  shape.lineTo(3.45, 2.85);   // front windshield slope
  shape.lineTo(5.35, 2.25);   // aerodynamic hood
  shape.lineTo(5.85, 1.45);   // front nose
  shape.lineTo(5.7, 0.95);    // front splitter
  shape.closePath();

  const extrudeSettings: THREE.ExtrudeGeometryOptions = {
    steps: 2,
    depth: 5.2,
    bevelEnabled: true,
    bevelThickness: 0.42,
    bevelSize: 0.32,
    bevelSegments: 5
  };

  const bodyGeo = new THREE.ExtrudeGeometry(shape, extrudeSettings);
  bodyGeo.translate(0, 0, -2.6);

  const shellMat = new THREE.MeshPhysicalMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.16,
    roughness: 0.12,
    metalness: 0.05,
    transmission: 0.15,
    clearcoat: 1.0,
    clearcoatRoughness: 0.08,
    side: THREE.DoubleSide,
    depthWrite: false
  });

  const bodyMesh = new THREE.Mesh(bodyGeo, shellMat);
  bodyMesh.name = 'rc-car-shell';
  bodyMesh.userData = { isShell: true };
  group.add(bodyMesh);
  hitMeshes.push(bodyMesh);

  // Subtle cyan wireframe edge highlights so the transparent body reads crisply
  const edges = new THREE.EdgesGeometry(bodyGeo, 24);
  const edgeLine = new THREE.LineSegments(
    edges,
    new THREE.LineBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.48
    })
  );
  group.add(edgeLine);

  // Translucent rear racing wing/spoiler
  const wingMat = new THREE.MeshPhysicalMaterial({
    color: 0x0ea5e9,
    transparent: true,
    opacity: 0.28,
    roughness: 0.15,
    clearcoat: 1.0,
    depthWrite: false
  });
  const wingBlade = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.12, 5.2), wingMat);
  wingBlade.position.set(-5.55, 3.25, 0);
  wingBlade.rotation.z = 0.18;
  wingBlade.userData = { isShell: true };
  group.add(wingBlade);
  hitMeshes.push(wingBlade);

  const strutGeo = new THREE.BoxGeometry(0.42, 0.78, 0.12);
  for (const z of [-1.85, 1.85]) {
    const strut = new THREE.Mesh(strutGeo, wingMat);
    strut.position.set(-5.35, 2.82, z);
    strut.userData = { isShell: true };
    group.add(strut);
    hitMeshes.push(strut);
  }

  // Headlight & taillight glowing accents on shell
  const headMat = new THREE.MeshStandardMaterial({
    color: 0xfef9c3,
    emissive: 0xfef08a,
    emissiveIntensity: 0.9,
    transparent: true,
    opacity: 0.65,
    depthWrite: false
  });
  const tailMat = new THREE.MeshStandardMaterial({
    color: 0xfecdd3,
    emissive: 0xf43f5e,
    emissiveIntensity: 0.9,
    transparent: true,
    opacity: 0.65,
    depthWrite: false
  });
  for (const z of [-1.75, 1.75]) {
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.34, 0.85), headMat);
    head.position.set(5.78, 1.68, z);
    group.add(head);

    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.32, 0.95), tailMat);
    tail.position.set(-5.8, 1.85, z);
    group.add(tail);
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
  const railGeo = new THREE.BoxGeometry(10.9, 0.18, 0.32);
  for (const z of [-2.15, 2.15]) {
    const rail = new THREE.Mesh(railGeo, frameMat);
    rail.position.set(0, 0.66, z);
    rail.castShadow = true;
    rail.receiveShadow = true;
    root.add(rail);
  }

  // Open skeletal cross-members (hollow air gaps so it clearly looks like a mechanical frame, NOT a PCB)
  const crossXs = [-5.25, -3.2, -1.2, 0.85, 2.85, 5.25];
  const crossGeo = new THREE.BoxGeometry(0.28, 0.14, 4.45);
  for (const x of crossXs) {
    const cross = new THREE.Mesh(crossGeo, strutMat);
    cross.position.set(x, 0.64, 0);
    cross.receiveShadow = true;
    root.add(cross);
  }

  // Two slender inner support bars for mounting individual component cradles
  const innerBarGeo = new THREE.BoxGeometry(9.6, 0.1, 0.14);
  for (const z of [-0.95, 0.95]) {
    const bar = new THREE.Mesh(innerBarGeo, strutMat);
    bar.position.set(0, 0.65, z);
    root.add(bar);
  }

  // Front & rear shock bumpers
  const bumperGeo = new THREE.BoxGeometry(0.32, 0.34, 4.9);
  const frontBumper = new THREE.Mesh(bumperGeo, insulatorMat);
  frontBumper.position.set(5.55, 0.78, 0);
  root.add(frontBumper);
  const rearBumper = new THREE.Mesh(bumperGeo, insulatorMat);
  rearBumper.position.set(-5.55, 0.78, 0);
  root.add(rearBumper);

  // Rear solid drive axle
  const rearAxle = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 6.0, 16), steelMat);
  rearAxle.rotation.x = Math.PI / 2;
  rearAxle.position.set(-4.65, 1.05, 0);
  root.add(rearAxle);

  // Rear axle bearing blocks
  for (const z of [-2.15, 2.15]) {
    const bearing = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.52, 0.38), frameMat);
    bearing.position.set(-4.65, 0.92, z);
    root.add(bearing);
  }

  // Rear differential / nylon crown-bevel gear mounted coaxially on rear axle (rotates around axle Z!)
  const rearSpurGearMount = new THREE.Group();
  rearSpurGearMount.position.set(-4.65, 1.05, 0.28);
  rearSpurGearMount.rotation.x = Math.PI / 2; // Aligns gear's local Y shaft axis with world Z rear axle
  const rearSpurGear = createGearMesh(0.48, 0.18, 16, 0xe2e8f0, 0.15);
  rearSpurGearMount.add(rearSpurGear);
  root.add(rearSpurGearMount);

  // Rear wheels
  const rearWheels: THREE.Group[] = [];
  for (const z of [-3.02, 3.02]) {
    const { pivot, spinner } = createSpokedWheel();
    pivot.position.set(-4.65, 1.05, z);
    root.add(pivot);
    rearWheels.push(spinner);
  }

  // Front axle beam + steering knuckles
  const frontBeam = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.24, 4.7), frameMat);
  frontBeam.position.set(4.65, 0.92, 0);
  root.add(frontBeam);

  // Steering rack bar driven by M2 steering motor
  const steeringRack = new THREE.Group();
  steeringRack.position.set(4.15, 0.88, 0);
  const rackBar = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.14, 2.3), steelMat);
  steeringRack.add(rackBar);
  // Rack teeth
  const rackToothGeo = new THREE.BoxGeometry(0.12, 0.1, 0.08);
  for (let i = -5; i <= 5; i++) {
    const t = new THREE.Mesh(rackToothGeo, new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.8, roughness: 0.3 }));
    t.position.set(0, 0.08, i * 0.16);
    steeringRack.add(t);
  }
  root.add(steeringRack);

  // Front steering knuckles + wheels
  const frontWheelPivots: THREE.Group[] = [];
  const frontWheelSpinners: THREE.Group[] = [];
  for (const z of [-3.02, 3.02]) {
    const { pivot, spinner } = createSpokedWheel();
    pivot.position.set(4.65, 1.05, z);
    // Kingpin post
    const kingpin = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.56, 12), steelMat);
    kingpin.position.set(0, 0, z > 0 ? -0.45 : 0.45);
    pivot.add(kingpin);
    root.add(pivot);
    frontWheelPivots.push(pivot);
    frontWheelSpinners.push(spinner);
  }

  // Chrome steering tie rods linking steeringRack to front wheel knuckles
  const rodGeo = new THREE.CylinderGeometry(0.045, 0.045, 1.55, 10);
  rodGeo.rotateX(Math.PI / 2);
  const tieRodLeft = new THREE.Mesh(rodGeo, steelMat);
  tieRodLeft.position.set(4.32, 0.92, -1.85);
  root.add(tieRodLeft);

  const tieRodRight = new THREE.Mesh(rodGeo, steelMat);
  tieRodRight.position.set(4.32, 0.92, 1.85);
  root.add(tieRodRight);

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
    rearWheels,
    frontWheelPivots,
    frontWheelSpinners,
    rearSpurGear,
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

      // Rotate rear wheels & coaxial rear axle gear (Forward = +X -> wheel top rolls toward +X -> negative Z angle)
      const deltaAngle = -wheelAngularVel * dt;
      for (const w of rearWheels) {
        w.rotation.z += deltaAngle;
      }
      // rearSpurGear sits inside rearSpurGearMount (rotation.x = +PI/2), so local Y IS world +Z axle!
      rearSpurGear.rotation.y += deltaAngle;

      // Also gently spin front wheels slightly only if desired? Actually rear-wheel-drive toy car:
      // keep front wheels free-spinning stationary so RWD mechanics are super accurate!

      // Smooth front wheel steering with spring return to center
      // Left (steerDir = -1): wheel nose turns toward -Z -> rotation.y positive!
      // Right (steerDir = +1): wheel nose turns toward +Z -> rotation.y negative!
      const targetSteer = -steerDir * 0.44; // ±25 degrees
      const steerRate = steerDir !== 0 ? 11.0 : 8.5;
      steerAngle += (targetSteer - steerAngle) * Math.min(1, dt * steerRate);

      for (const p of frontWheelPivots) {
        p.rotation.y = steerAngle;
      }

      // Slide steering rack & tilt tie rods proportionally
      const rackShift = steerAngle * 0.65;
      steeringRack.position.z = rackShift;
      tieRodLeft.position.z = -1.85 + rackShift * 0.55;
      tieRodRight.position.z = 1.85 + rackShift * 0.55;
      tieRodLeft.rotation.y = steerAngle * 0.25;
      tieRodRight.rotation.y = steerAngle * 0.25;

      return { wheelAngularVel, steerAngle };
    }
  };
}
