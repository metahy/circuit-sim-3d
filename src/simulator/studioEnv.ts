import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { StudioTheme } from './types';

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

function createDeskGrid(centerColor: number, gridColor: number, opacity: number): THREE.GridHelper {
  const grid = new THREE.GridHelper(64, 80, centerColor, gridColor);
  grid.position.y = 0.003;
  const mats = Array.isArray(grid.material) ? grid.material : [grid.material];
  for (const m of mats) {
    m.transparent = true;
    m.opacity = opacity;
    m.depthWrite = false;
  }
  return grid;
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
  private deskGridDark: THREE.GridHelper;
  private deskGridLight: THREE.GridHelper;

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
    this.keyLight.position.set(10, 22, 14);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.camera.left = -24;
    this.keyLight.shadow.camera.right = 24;
    this.keyLight.shadow.camera.top = 24;
    this.keyLight.shadow.camera.bottom = -24;
    this.keyLight.shadow.bias = -0.0005;
    scene.add(this.keyLight);

    this.fillLight = new THREE.DirectionalLight(0x93c5fd, 0.45);
    this.fillLight.position.set(-12, 11, -10);
    scene.add(this.fillLight);

    // Matte silicone ESD workbench mat (dark) & pearl-gray CAD studio mat (light)
    this.deskTexDark = createDeskMatTexture('#1e2a3b', '#152030', '#111a28');
    this.deskTexLight = createDeskMatTexture('#e6edf5', '#d9e3ef', '#c8d4e3');
    this.deskMat = new THREE.MeshStandardMaterial({
      map: this.deskTexDark,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.12
    });
    this.deskMesh = new THREE.Mesh(new THREE.PlaneGeometry(72, 54), this.deskMat);
    this.deskMesh.rotation.x = -Math.PI / 2;
    this.deskMesh.receiveShadow = true;
    scene.add(this.deskMesh);

    this.deskGridDark = createDeskGrid(0x2d435f, 0x1e2e44, 0.52);
    this.deskGridLight = createDeskGrid(0x94a3b8, 0xb8c5d6, 0.65);
    this.deskGridLight.visible = false;
    scene.add(this.deskGridDark, this.deskGridLight);

    this.setTheme('dark');
  }

  setTheme(theme: StudioTheme) {
    this.theme = theme;
    const isLight = theme === 'light';
    const bgHex = isLight ? 0xc8d4e3 : 0x111a28;
    this.scene.background = new THREE.Color(bgHex);
    this.scene.fog = new THREE.FogExp2(bgHex, isLight ? 0.0095 : 0.011);
    this.scene.environmentIntensity = isLight ? 0.65 : 0.42;
    this.renderer.toneMappingExposure = isLight ? 1.0 : 1.02;

    this.deskMat.map = isLight ? this.deskTexLight : this.deskTexDark;
    this.deskMat.envMapIntensity = isLight ? 0.22 : 0.12;
    this.deskMat.needsUpdate = true;
    this.deskGridDark.visible = !isLight;
    this.deskGridLight.visible = isLight;

    this.hemiLight.color.setHex(isLight ? 0xffffff : 0xe2e8f0);
    this.keyLight.intensity = isLight ? 1.2 : 1.15;
    this.fillLight.color.setHex(isLight ? 0xe0f2fe : 0x93c5fd);
    this.fillLight.intensity = isLight ? 0.5 : 0.45;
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
}
