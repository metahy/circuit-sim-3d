import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  WORKBENCH_COLS,
  WORKBENCH_D,
  WORKBENCH_HALF_D,
  WORKBENCH_HALF_W,
  WORKBENCH_ROWS,
  WORKBENCH_W
} from './catalog';
import { StudioTheme } from './types';

const KEY_LIGHT_OFFSET = new THREE.Vector3(10, 22, 14);
export const WORKBENCH_GRID_OFFSET_Y = 0.003;

function createDeskMatTexture(innerHex: string, midHex: string, outerHex: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(256, 256, 24, 256, 256, 256);
  grad.addColorStop(0, innerHex);
  grad.addColorStop(0.55, midHex);
  grad.addColorStop(1, outerHex);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Build a crisp rectangular grid aligned 1:1 with the workbench bounds (cols × rows) plus an outer perimeter frame.
 * Used identically for the desk (Layer 1) and elevated workplanes (Layer 2 & Layer 3) so all 3 tiers match vertically!
 */
export function buildWorkbenchGrid(
  centerColor: number,
  gridColor: number,
  borderColor: number,
  opacity: number,
  borderOpacity = Math.min(0.9, opacity + 0.22),
  renderOrder = -1
) {
  const hw = WORKBENCH_HALF_W;
  const hd = WORKBENCH_HALF_D;
  const stepX = WORKBENCH_W / WORKBENCH_COLS;
  const stepZ = WORKBENCH_D / WORKBENCH_ROWS;
  const halfCol = WORKBENCH_COLS / 2;
  const halfRow = WORKBENCH_ROWS / 2;

  const pts: number[] = [];
  for (let i = 1; i < WORKBENCH_COLS; i++) {
    if (i === halfCol) continue;
    const x = -hw + i * stepX;
    pts.push(x, 0, -hd, x, 0, hd);
  }
  for (let j = 1; j < WORKBENCH_ROWS; j++) {
    if (j === halfRow) continue;
    const z = -hd + j * stepZ;
    pts.push(-hw, 0, z, hw, 0, z);
  }

  const gridGeo = new THREE.BufferGeometry();
  gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const gridMat = new THREE.LineBasicMaterial({
    color: gridColor,
    transparent: true,
    opacity,
    depthWrite: false
  });
  const gridLines = new THREE.LineSegments(gridGeo, gridMat);

  const centerGeo = new THREE.BufferGeometry();
  centerGeo.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([0, 0, -hd, 0, 0, hd, -hw, 0, 0, hw, 0, 0], 3)
  );
  const centerMat = gridMat.clone();
  centerMat.color.setHex(centerColor);
  const centerLines = new THREE.LineSegments(centerGeo, centerMat);

  const borderGeo = new THREE.BufferGeometry();
  borderGeo.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([-hw, 0, -hd, hw, 0, -hd, hw, 0, hd, -hw, 0, hd], 3)
  );
  const borderMat = new THREE.LineBasicMaterial({
    color: borderColor,
    transparent: true,
    opacity: borderOpacity,
    depthWrite: false
  });
  const borderLoop = new THREE.LineLoop(borderGeo, borderMat);

  const group = new THREE.Group();
  // Set renderOrder directly on renderable leaf objects (Three.js does not inherit Group.renderOrder).
  gridLines.renderOrder = renderOrder;
  centerLines.renderOrder = renderOrder;
  borderLoop.renderOrder = renderOrder;
  group.add(gridLines, centerLines, borderLoop);
  group.position.y = WORKBENCH_GRID_OFFSET_Y;
  return {
    group,
    setCenterHighlighted(highlighted: boolean) {
      centerMat.color.setHex(highlighted ? centerColor : gridColor);
    },
    dispose() {
      gridGeo.dispose();
      gridMat.dispose();
      centerGeo.dispose();
      centerMat.dispose();
      borderGeo.dispose();
      borderMat.dispose();
    }
  };
}

/**
 * Encapsulates studio lighting, RoomEnvironment IBL, dual-theme workbench desk & grids,
 * and automatic underside lighting / desk-floor visibility.
 */
export class StudioEnvironment {
  theme: StudioTheme = 'dark';

  private scene: THREE.Scene;
  private renderer: THREE.WebGLRenderer;
  private envTex: THREE.Texture;
  private hemiLight: THREE.HemisphereLight;
  private keyLight: THREE.DirectionalLight;
  private fillLight: THREE.DirectionalLight;
  private deskMesh: THREE.Mesh;
  private deskMat: THREE.MeshStandardMaterial;
  private deskTexDark: THREE.CanvasTexture;
  private deskTexLight: THREE.CanvasTexture;
  private deskGridDark: ReturnType<typeof buildWorkbenchGrid>;
  private deskGridLight: ReturnType<typeof buildWorkbenchGrid>;
  private deskCenterHighlighted = true;

  private readonly hemiGroundDarkTop = new THREE.Color(0x334155);
  private readonly hemiGroundDarkBottom = new THREE.Color(0xcbd5e1);
  private readonly hemiGroundLightTop = new THREE.Color(0x94a3b8);
  private readonly hemiGroundLightBottom = new THREE.Color(0xe2e8f0);

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
    this.scene = scene;
    this.renderer = renderer;

    // One-time procedural studio IBL (properly disposes temporary RoomEnvironment geometry/materials!)
    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    this.envTex = pmrem.fromScene(roomEnv, 0.04).texture;
    roomEnv.dispose();
    pmrem.dispose();
    scene.environment = this.envTex;

    this.hemiLight = new THREE.HemisphereLight(0xe2e8f0, 0x334155, 0.62);
    scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xffffff, 1.15);
    this.keyLight.position.copy(KEY_LIGHT_OFFSET);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    // Crisp ±24 shadow frustum that follows the orbit target with tight near/far for 7x better depth precision
    this.keyLight.shadow.camera.left = -24;
    this.keyLight.shadow.camera.right = 24;
    this.keyLight.shadow.camera.top = 24;
    this.keyLight.shadow.camera.bottom = -24;
    this.keyLight.shadow.camera.near = 4;
    this.keyLight.shadow.camera.far = 70;
    this.keyLight.shadow.bias = -0.0005;
    scene.add(this.keyLight, this.keyLight.target);

    this.fillLight = new THREE.DirectionalLight(0x93c5fd, 0.45);
    this.fillLight.position.set(-12, 11, -10);
    scene.add(this.fillLight);

    // Matte silicone ESD workbench mat (dark) & pearl-gray CAD studio mat (light), sized 1:1 to WORKBENCH_W × WORKBENCH_D
    this.deskTexDark = createDeskMatTexture('#1e2a3b', '#152030', '#111a28');
    this.deskTexLight = createDeskMatTexture('#e6edf5', '#d9e3ef', '#c8d4e3');
    this.deskMat = new THREE.MeshStandardMaterial({
      map: this.deskTexDark,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.12
    });
    this.deskMesh = new THREE.Mesh(new THREE.PlaneGeometry(WORKBENCH_W, WORKBENCH_D), this.deskMat);
    this.deskMesh.rotation.x = -Math.PI / 2;
    this.deskMesh.receiveShadow = true;
    scene.add(this.deskMesh);

    this.deskGridDark = buildWorkbenchGrid(0x38587a, 0x22344d, 0x38bdf8, 0.54, 0.42, -2);
    this.deskGridLight = buildWorkbenchGrid(0x64748b, 0x9fb0c5, 0x475569, 0.58, 0.52, -2);
    scene.add(this.deskGridDark.group, this.deskGridLight.group);

    this.setTheme('dark');
  }

  setTheme(theme: StudioTheme) {
    this.theme = theme;
    const isLight = theme === 'light';
    const bgHex = isLight ? 0xc8d4e3 : 0x111a28;
    this.scene.background = new THREE.Color(bgHex);
    // Gentle distance fog so zooming out to inspect the entire workbench in top view stays crystal clear!
    this.scene.fog = new THREE.FogExp2(bgHex, isLight ? 0.0024 : 0.0028);
    this.scene.environmentIntensity = isLight ? 0.65 : 0.42;
    this.renderer.toneMappingExposure = isLight ? 1.0 : 1.02;

    this.deskMat.map = isLight ? this.deskTexLight : this.deskTexDark;
    this.deskMat.envMapIntensity = isLight ? 0.22 : 0.12;
    this.deskGridDark.group.visible = !isLight;
    this.deskGridLight.group.visible = isLight;

    this.hemiLight.color.setHex(isLight ? 0xffffff : 0xe2e8f0);
    this.keyLight.intensity = isLight ? 1.2 : 1.15;
    this.fillLight.color.setHex(isLight ? 0xe0f2fe : 0x93c5fd);
    this.fillLight.intensity = isLight ? 0.5 : 0.45;
  }

  setDeskCenterHighlighted(highlighted: boolean) {
    if (this.deskCenterHighlighted === highlighted) return;
    this.deskCenterHighlighted = highlighted;
    this.deskGridDark.setCenterHighlighted(highlighted);
    this.deskGridLight.setCenterHighlighted(highlighted);
  }

  /** Hide opaque desk floor & boost HemisphereLight ground fill smoothly when camera orbits underneath */
  updateForCameraY(camY: number) {
    this.deskMesh.visible = camY >= -0.02;
    const underT = THREE.MathUtils.clamp((-camY + 0.15) / 1.4, 0, 1);
    const gTop = this.theme === 'light' ? this.hemiGroundLightTop : this.hemiGroundDarkTop;
    const gBot = this.theme === 'light' ? this.hemiGroundLightBottom : this.hemiGroundDarkBottom;
    this.hemiLight.groundColor.copy(gTop).lerp(gBot, underT);
    this.hemiLight.intensity = (this.theme === 'light' ? 0.85 : 0.62) + underT * 0.35;
  }

  /** Re-center the key-light shadow frustum on the orbit target (snapped to 1 unit so shadows never shimmer) */
  updateShadowFocus(target: THREE.Vector3) {
    const fx = Math.round(target.x);
    const fz = Math.round(target.z);
    const lt = this.keyLight.target.position;
    if (lt.x === fx && lt.z === fz) return;
    lt.set(fx, 0, fz);
    this.keyLight.position.set(fx + KEY_LIGHT_OFFSET.x, KEY_LIGHT_OFFSET.y, fz + KEY_LIGHT_OFFSET.z);
  }

  dispose() {
    this.scene.environment = null;
    this.envTex.dispose();
    this.deskTexDark.dispose();
    this.deskTexLight.dispose();
    this.deskMesh.geometry.dispose();
    this.deskMat.dispose();
    this.deskGridDark.dispose();
    this.deskGridLight.dispose();
    this.keyLight.shadow.map?.dispose();
  }
}
