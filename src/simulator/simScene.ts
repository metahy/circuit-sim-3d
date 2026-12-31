import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  BREADBOARD_TOP_Y,
  findNearestBoardHole,
  getBusHolesForHole,
  getHoleWorldPos,
  hasPinPluggedOnBoard,
  HOLE_SNAP_RADIUS,
  resolveComponentBaseY
} from './breadboard';
import { TraceBusHighlight } from './circuitTrace';
import { CAMERA_FRAME_FILL, perspectiveFrameDistance } from './cameraFraming';
import {
  getCatalogItem,
  getPinWorldXZ,
  LAYER_HEIGHT,
  PITCH,
  rotateGridOffset,
  WORKBENCH_D,
  WORKBENCH_HALF_D,
  WORKBENCH_HALF_W,
  WORKBENCH_W
} from './catalog';
import { getDeckWireNotches } from './deckWireNotches';
import {
  AXLE_HUB_LOCAL_Y,
  CHASSIS_CLEARANCE_Y,
  CHASSIS_PLATE_THICK,
  collectMotorWheelAdapters,
  getAxleWorldLength,
  getCarrierDimensions,
  getGearHubLocalY,
  getGearOuterRadius,
  getGearTeeth,
  resolveDeckPostPositions,
  solveDrivetrainRpm,
  VISUAL_OMEGA_SCALE
} from './drivetrain';
import {
  buildComponentNode,
  buildWireNode,
  buildWirePlugNode,
  Comp3DNode,
  createSharedSceneAssets,
  disposeGroupChildren,
  getSlideActuatorX,
  liftXrayColor,
  SharedSceneAssets,
  tempToThermalColor,
  Wire3DNode,
  WirePlug3D
} from './partMeshFactory';
import { buildWorkbenchGrid, StudioEnvironment, WORKBENCH_GRID_OFFSET_Y } from './studioEnv';
import {
  PlacementAidState,
  SceneRenderState,
  SimComponentInstance,
  SimFrameResult,
  SimWireInstance,
  StudioTheme,
  WireEndpoint
} from './types';
import {
  DUPONT_BOOT_CENTER_Y, DUPONT_HOUSING_CENTER_Y, DUPONT_HOUSING_HEIGHT, DUPONT_HOUSING_WIDTH,
  DUPONT_PIN_INSERTION_DEPTH, DUPONT_WIRE_EXIT_Y, sampleWirePath, WireTubeGeometry
} from './wireGeometry';
import {
  assignWireLayersWithPlans,
  buildWirePlanCurve,
  createPreviewWireRouter,
  WIRE_BASE_CLEARANCE,
  WireObstacleBox
} from './wireRouter';

interface SmokePuff {
  x: number;
  y: number;
  z: number;
  velY: number;
  life: number;
  maxLife: number;
  burned: boolean;
}

type PreviewPlugKind = 'none' | 'male' | 'female';
type MovingPreviewPlugKind = PreviewPlugKind | 'loose-male';

interface BusPost3D {
  group: THREE.Group;
  mat: THREE.MeshStandardMaterial;
  compUid: string;
  wireUids: Set<string>;
}

interface WireVisual {
  key: string;
  group: THREE.Group;
  plugHits: THREE.Mesh[];
}

interface TraceRing {
  x: number;
  y: number;
  z: number;
  color: number;
}

interface TraceSegment extends TraceRing {
  length: number;
  angle: number;
}

interface BoardTrace {
  rings: TraceRing[];
  segments: TraceSegment[];
}

function createTraceMaterial(opacity: number): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    transparent: true,
    opacity,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    depthWrite: false
  });
}

type CameraAnimation = {
  startTarget: THREE.Vector3;
  endTarget: THREE.Vector3;
  elapsed: number;
  duration: number;
  frameBounds?: THREE.Box3;
} & (
  | {
      kind: 'perspective';
      startSph: THREE.Spherical;
      endSph: THREE.Spherical;
      dTheta: number;
      topViewOnFinish: boolean;
      startTopMix: number;
      startTopScale: number;
    }
  | { kind: 'top-fit'; startZoom: number; endZoom: number; startDistance: number; endDistance: number }
);

const HOME_DIRECTION = new THREE.Vector3(0, 9.2, 8.2).normalize();
const HOME_FRAME = new THREE.Box3(new THREE.Vector3(-12, 0, -8), new THREE.Vector3(12, 0, 8));

export class SimulatorScene3D {
  readonly scene: THREE.Scene;
  readonly renderer: THREE.WebGLRenderer;
  private readonly perspectiveCamera: THREE.PerspectiveCamera;
  private readonly perspectiveControls: OrbitControls;
  private readonly topCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 220);
  private readonly topControls: OrbitControls;
  private topView = false;
  private viewportWidth = 0;
  private viewportHeight = 0;

  get camera(): THREE.PerspectiveCamera | THREE.OrthographicCamera {
    return this.topView ? this.topCamera : this.perspectiveCamera;
  }

  get controls(): OrbitControls {
    return this.topView ? this.topControls : this.perspectiveControls;
  }

  private assets: SharedSceneAssets;

  private compRoot = new THREE.Group();
  private wireRoot = new THREE.Group();
  private fxRoot = new THREE.Group();

  private compNodes = new Map<string, Comp3DNode>();
  private compGeometryKeys = new WeakMap<Comp3DNode, string>();
  private compDataMap = new Map<string, SimComponentInstance>();
  private coupledRpm = new Map<string, number>();
  private readonly motorWheelAdapters = new Map<string, string>();
  private wireNodes = new Map<string, Wire3DNode>();
  private wireVisuals = new Map<string, WireVisual>();
  private busPosts: BusPost3D[] = [];
  private mcuFlashPulseUntil = new Map<string, number>();
  private previewWireRouter = createPreviewWireRouter([]);
  private raycaster = new THREE.Raycaster();
  private allowPlugGrab = false;
  private replugHiddenWireUid: string | null = null;
  private placementWirePreview: {
    lines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineDashedMaterial>;
    endpoints: Map<string, { from: THREE.Vector3; to: THREE.Vector3 }>;
    affected: Set<string>;
  } | null = null;
  private scratchUp = new THREE.Vector3(0, 1, 0);
  private scratchPos = new THREE.Vector3();
  private scratchTan = new THREE.Vector3();
  private scratchColorA = new THREE.Color();
  private scratchColorB = new THREE.Color();
  private scratchHsl: THREE.HSL = { h: 0, s: 0, l: 0 };
  private studioEnv!: StudioEnvironment;
  private camAnim: CameraAnimation | null = null;
  private orbitProjection: { zoom: number; elapsed: number } | null = null;
  private cameraAnimationInterrupted = false;
  private topProjectionMix = 0;
  private topProjectionZoom = 1;
  private topProjectionScratch = new THREE.Matrix4();
  private scratchSpherical = new THREE.Spherical();
  private scratchOffset = new THREE.Vector3();

  private pinHitMeshes: THREE.Object3D[] = [];
  private compHitMeshes: THREE.Object3D[] = [];
  private boardHitMeshes: THREE.Object3D[] = [];
  private boardPickHits: THREE.Intersection[] = [];
  private wireHitMeshes: THREE.Object3D[] = [];
  private wirePlugHitMeshes: THREE.Mesh[] = [];

  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private workPlaneGroup = new THREE.Group();
  private workPlaneSheetMat!: THREE.MeshBasicMaterial;
  private workPlaneGridL2!: ReturnType<typeof buildWorkbenchGrid>;
  private workPlaneGridL3!: ReturnType<typeof buildWorkbenchGrid>;
  private activeWorkY = 0;

  // Bus highlight markers (3 InstancedMeshes = at most 3 draw calls even for 830-hole rails & 16-pin DIP ICs!)
  private busHighlightGroup = new THREE.Group();
  private busHighlightInst!: THREE.InstancedMesh;
  private pinHoleHighlightInst!: THREE.InstancedMesh;
  private blockedHoleHighlightInst!: THREE.InstancedMesh;
  private readonly busHighlightCap = 128;
  private readonly pinHoleHighlightCap = 24;
  private readonly blockedHoleHighlightCap = 128;
  private readonly instDummy = new THREE.Object3D();
  private busHighlightMat!: THREE.MeshBasicMaterial;
  private pinHoleHighlightMat!: THREE.MeshBasicMaterial;
  private blockedHoleHighlightMat!: THREE.MeshBasicMaterial;
  /** Quantized numeric keys of breadboard holes currently showing an active highlight circle */
  private activeHighlightKeySet = new Set<number>();

  // Observation-mode glowing copper bus strips & active hole rings
  private readonly traceBusGroup = new THREE.Group();
  private readonly traceRingGeo = new THREE.RingGeometry(0.056, 0.108, 20).rotateX(-Math.PI / 2);
  private readonly traceSegmentGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  private readonly traceRingMat = createTraceMaterial(0.96);
  private readonly traceGlowMat = createTraceMaterial(0.28);
  private readonly traceCoreMat = createTraceMaterial(0.92);
  private activeTraceKeySet = new Set<number>();
  private lastTraceBusSig = '';

  // Target snap reticle during wire drawing / re-plugging
  private wireTargetReticle!: THREE.Mesh;

  // CAD-style 3D corner-bracket selection frame (Edit mode)
  private selectionGroup = new THREE.Group();
  private selectionBars: { mesh: THREE.Mesh; sx: number; sy: number; sz: number; axis: 'x' | 'y' | 'z' }[] = [];
  private selectionBasePad!: THREE.Mesh;

  // Soft floor spotlight halo (Observation mode read-only probing)
  private probeHaloMesh!: THREE.Mesh;
  private probePulsePhase = 0;

  // Live rubber-band preview wire & moving Dupont plugs (male for breadboard holes, female for desk pins!)
  private previewWireMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.88 });
  private previewWireXrayMat = new THREE.MeshBasicMaterial({
    color: 0x7dd3fc,
    transparent: true,
    opacity: 0.42,
    depthTest: true,
    depthFunc: THREE.GreaterDepth,
    depthWrite: false
  });
  private previewWireGeometry = new WireTubeGeometry(true);
  private previewWireMesh = new THREE.Mesh(this.previewWireGeometry, this.previewWireMat);
  private previewWireXrayMesh = new THREE.Mesh(this.previewWireGeometry, this.previewWireXrayMat);
  private previewWireRequest = {
    dirty: false,
    active: false,
    start: new THREE.Vector3(),
    end: new THREE.Vector3(),
    color: 0x38bdf8,
    movingPlugKind: 'none' as MovingPreviewPlugKind,
    startPlugKind: 'none' as PreviewPlugKind,
    ignoreWireUid: null as string | null,
    isBlocked: false,
    fixedIsPin: false
  };
  private previewPlugGroup = new THREE.Group();
  private previewPlugHousingMat = new THREE.MeshStandardMaterial({ color: 0x232e3f, roughness: 0.44, metalness: 0.15 });
  private previewPlugBootMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.38 });
  private previewFemalePlugGroup = new THREE.Group();
  private previewFemaleBootMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.38 });
  private previewStartPlugGroup = new THREE.Group();
  private previewStartPlugBootMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.38 });
  private previewStartFemaleGroup = new THREE.Group();
  private previewStartFemaleBootMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.38 });

  // Placement ghost preview while dragging a part from the palette (uses real cached 3D component models!)
  private ghostGroup = new THREE.Group();
  private ghostModelCache = new Map<
    string,
    { root: THREE.Group; bodyMats: THREE.MeshStandardMaterial[] }
  >();
  private activeGhostModelKey: string | null = null;
  private ghostPinDots: THREE.Mesh[] = [];
  private scratchPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private frameSeenMats = new Set<THREE.Material>();

  // Precision 3D placement aids (zero per-frame allocations; hidden whenever not dragging/nudging)
  private aidGroup = new THREE.Group();
  private aidLocalGrid!: THREE.LineSegments;
  private aidFootprintLine!: THREE.LineLoop;
  private aidFootprintLineMat!: THREE.LineBasicMaterial;
  private aidFootprintFill!: THREE.Mesh;
  private aidFootprintFillMat!: THREE.MeshBasicMaterial;
  private aidCrossLine!: THREE.LineSegments;
  private aidDropLine!: THREE.Line;
  private aidDropRing!: THREE.Mesh;
  private aidGuideLines: { line: THREE.Line; mat: THREE.LineBasicMaterial }[] = [];
  private aidGearMeshMarker!: THREE.Group;

  // Fixed pool of scene PointLights dynamically assigned to the brightest lit LEDs each frame.
  // Keeping NUM_POINT_LIGHTS constant from boot completely eliminates WebGL shader recompilation freezes on LED placement!
  private readonly LED_LIGHT_POOL_SIZE = 6;
  private ledLightPool: THREE.PointLight[] = [];
  private ledLightSlots: { x: number; y: number; z: number; hex: number; intensity: number }[] = [];

  // Pooled single-draw-call instanced smoke puffs & wire current arrows (0 per-frame material/mesh allocations!)
  private readonly SMOKE_POOL_CAP = 48;
  private smokePuffs: SmokePuff[] = [];
  private smokeGeo = new THREE.SphereGeometry(0.08, 8, 8);
  private smokeMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.56, depthWrite: false });
  private smokeInstMesh!: THREE.InstancedMesh;
  private smokeSpawnAccum = 0;

  private readonly ARROW_POOL_CAP = 512;
  private arrowInstMat = new THREE.MeshStandardMaterial({
    color: 0xfef08a,
    emissive: 0xfacc15,
    emissiveIntensity: 0.9,
    roughness: 0.25
  });
  private arrowInstMesh!: THREE.InstancedMesh;
  private readonly instMatrix = new THREE.Matrix4();
  private readonly instScale = new THREE.Vector3();
  private readonly instQuat = new THREE.Quaternion();
  private readonly instColor = new THREE.Color();
  private readonly onWebGLContextRestored: () => void;

  private thermalMode = false;
  private xrayMode = false;
  private renderDirty = true;
  private lastRenderState: SceneRenderState | null = null;
  private lastRenderSimulation: SimFrameResult | null = null;

  constructor(container: HTMLElement) {
    this.scene = new THREE.Scene();

    this.perspectiveCamera = new THREE.PerspectiveCamera(42, 1, 0.1, 220);
    this.perspectiveCamera.position.set(0, 9.4, 8.2);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    container.appendChild(this.renderer.domElement);
    const requestRender = () => { this.renderDirty = true; };
    this.onWebGLContextRestored = requestRender;
    this.renderer.domElement.addEventListener('webglcontextrestored', requestRender);

    this.perspectiveControls = new OrbitControls(this.perspectiveCamera, this.renderer.domElement);
    this.perspectiveControls.enableDamping = true;
    this.perspectiveControls.dampingFactor = 0.08;
    this.perspectiveControls.target.set(0, WORKBENCH_GRID_OFFSET_Y, 0);
    this.perspectiveControls.minDistance = 2.0;
    this.perspectiveControls.maxDistance = 100;
    this.perspectiveControls.maxPolarAngle = Math.PI * 0.96;
    const interruptCameraAnimation = () => {
      // The canvas pointer-down handler must pick against the frame still on screen.
      this.cameraAnimationInterrupted = this.camAnim !== null || this.orbitProjection !== null;
    };
    this.perspectiveControls.addEventListener('start', interruptCameraAnimation);
    this.perspectiveControls.addEventListener('change', requestRender);
    this.perspectiveControls.update();

    // OrbitControls uses camera.up to define its orbit axis. Looking down Y with -Z at
    // the top of the screen corresponds to a fixed polar angle of PI/2 in that basis.
    this.topCamera.up.set(0, 0, -1);
    this.topCamera.position.set(0, 12, 0);
    this.topControls = new OrbitControls(this.topCamera, this.renderer.domElement);
    this.topControls.enabled = false;
    this.topControls.enableRotate = false;
    this.topControls.minPolarAngle = this.topControls.maxPolarAngle = Math.PI / 2;
    this.topControls.minAzimuthAngle = this.topControls.maxAzimuthAngle = 0;
    this.topControls.mouseButtons.LEFT = null;
    this.topControls.touches.ONE = THREE.TOUCH.PAN;
    this.topControls.addEventListener('start', interruptCameraAnimation);
    this.topControls.addEventListener('change', requestRender);
    this.resize(container.clientWidth, container.clientHeight);

    this.assets = createSharedSceneAssets();
    this.studioEnv = new StudioEnvironment(this.scene, this.renderer);
    this.setupWorkplaneHelper();
    this.setupOverlayHelpers();
    this.setupPlacementAidHelpers();

    this.scene.add(this.compRoot, this.wireRoot, this.fxRoot, this.busHighlightGroup, this.traceBusGroup);
    this.previewWireMesh.visible = this.previewWireXrayMesh.visible = false;
    this.previewWireMesh.frustumCulled = this.previewWireXrayMesh.frustumCulled = false;
    this.previewWireXrayMesh.renderOrder = 32;
    this.fxRoot.add(this.previewWireMesh, this.previewWireXrayMesh);
    this.raycaster.params.Line = { threshold: 0.048 };

    // Placement ghost pin highlight frames (real 3D component model is lazily cached per modelId)
    for (let i = 0; i < 16; i++) {
      const pm = new THREE.Mesh(
        this.assets.socketFrameGeo,
        new THREE.MeshBasicMaterial({
          color: 0xfacc15,
          transparent: true,
          opacity: 0.96,
          side: THREE.DoubleSide,
          depthTest: false,
          depthWrite: false
        })
      );
      pm.renderOrder = 25;
      pm.visible = false;
      this.ghostGroup.add(pm);
      this.ghostPinDots.push(pm);
    }
    this.ghostGroup.visible = false;
    this.fxRoot.add(this.ghostGroup);

    for (let i = 0; i < this.LED_LIGHT_POOL_SIZE; i++) {
      const pt = new THREE.PointLight(0xffffff, 0, 4.5, 1.45);
      this.fxRoot.add(pt);
      this.ledLightPool.push(pt);
      this.ledLightSlots.push({ x: 0, y: 0, z: 0, hex: 0xffffff, intensity: 0 });
    }

    this.smokeInstMesh = new THREE.InstancedMesh(this.smokeGeo, this.smokeMat, this.SMOKE_POOL_CAP);
    this.smokeInstMesh.count = 0;
    this.smokeInstMesh.frustumCulled = false;
    this.smokeInstMesh.renderOrder = 28;
    this.fxRoot.add(this.smokeInstMesh);

    this.arrowInstMesh = new THREE.InstancedMesh(this.assets.arrowGeo, this.arrowInstMat, this.ARROW_POOL_CAP);
    this.arrowInstMesh.count = 0;
    this.arrowInstMesh.frustumCulled = false;
    this.fxRoot.add(this.arrowInstMesh);
  }

  private setupWorkplaneHelper() {
    // Full-workbench elevated translucent reference workplanes for Layer 2 (cyan) & Layer 3 (indigo),
    // Match the workbench footprint and 4×PITCH grid.
    this.workPlaneGridL2 = buildWorkbenchGrid(0x38bdf8, 0x0ea5e9, 0x38bdf8, 0.28, 0.56, -1);
    this.workPlaneGridL3 = buildWorkbenchGrid(0xa5b4fc, 0x818cf8, 0x818cf8, 0.3, 0.58, -1);
    this.workPlaneGridL3.group.visible = false;
    this.workPlaneSheetMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.045,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const wpSheet = new THREE.Mesh(
      new THREE.PlaneGeometry(WORKBENCH_W, WORKBENCH_D),
      this.workPlaneSheetMat
    );
    wpSheet.rotation.x = -Math.PI / 2;
    wpSheet.renderOrder = -1;
    this.workPlaneGroup.add(wpSheet, this.workPlaneGridL2.group, this.workPlaneGridL3.group);
    this.workPlaneGroup.visible = false;
    this.scene.add(this.workPlaneGroup);
  }

  private setupPlacementAidHelpers() {
    // 1) Local fine 1-pitch (0.28) reference grid (12×12 cells) floating cleanly around the dragged part's footprint
    const halfCells = 6;
    const span = halfCells * PITCH;
    const gridPts: number[] = [];
    for (let i = -halfCells; i <= halfCells; i++) {
      const c = i * PITCH;
      gridPts.push(-span, 0, c, span, 0, c);
      gridPts.push(c, 0, -span, c, 0, span);
    }
    const gridGeo = new THREE.BufferGeometry();
    gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(gridPts, 3));
    this.aidLocalGrid = new THREE.LineSegments(
      gridGeo,
      new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.24, depthWrite: false })
    );
    this.aidLocalGrid.renderOrder = 20;

    // 2) Unit footprint outline + soft translucent fill pad scaled to component's real world (w, d)
    const fpGeo = new THREE.BufferGeometry();
    fpGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0, 0.5], 3)
    );
    this.aidFootprintLineMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.92,
      depthWrite: false
    });
    this.aidFootprintLine = new THREE.LineLoop(fpGeo, this.aidFootprintLineMat);
    this.aidFootprintLine.renderOrder = 23;

    const fillGeo = new THREE.PlaneGeometry(1, 1);
    fillGeo.rotateX(-Math.PI / 2);
    this.aidFootprintFillMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.09,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    this.aidFootprintFill = new THREE.Mesh(fillGeo, this.aidFootprintFillMat);
    this.aidFootprintFill.renderOrder = 21;

    // 3) Center reticle crosshair
    const crossGeo = new THREE.BufferGeometry();
    crossGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-0.22, 0, 0, 0.22, 0, 0, 0, 0, -0.22, 0, 0, 0.22], 3)
    );
    this.aidCrossLine = new THREE.LineSegments(
      crossGeo,
      new THREE.LineBasicMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.95, depthWrite: false })
    );
    this.aidCrossLine.renderOrder = 24;

    // 4) Vertical drop plumb-line & landing ring for elevated parts (eliminates 3D depth parallax!)
    const dropGeo = new THREE.BufferGeometry();
    dropGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 1, 0], 3));
    this.aidDropLine = new THREE.Line(
      dropGeo,
      new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.85, depthWrite: false })
    );
    this.aidDropLine.renderOrder = 24;
    this.aidDropLine.frustumCulled = false;
    const dropRingGeo = new THREE.RingGeometry(0.06, 0.11, 20);
    dropRingGeo.rotateX(-Math.PI / 2);
    this.aidDropRing = new THREE.Mesh(
      dropRingGeo,
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthWrite: false
      })
    );
    this.aidDropRing.renderOrder = 24;

    // 5) Pre-allocated Smart Guides pool (X & Z alignment lines)
    for (let i = 0; i < 2; i++) {
      const gGeo = new THREE.BufferGeometry();
      gGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0], 3));
      const gMat = new THREE.LineBasicMaterial({
        color: 0x22d3ee,
        transparent: true,
        opacity: 0.92,
        depthWrite: false
      });
      const gLine = new THREE.Line(gGeo, gMat);
      gLine.renderOrder = 24;
      gLine.frustumCulled = false;
      gLine.visible = false;
      this.aidGuideLines.push({ line: gLine, mat: gMat });
      this.aidGroup.add(gLine);
    }

    // 6) 3D emerald gear-meshing contact beacon (visible from any orbit angle!)
    this.aidGearMeshMarker = new THREE.Group();
    const meshCore = new THREE.Mesh(
      new THREE.SphereGeometry(0.055, 14, 12),
      new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0.95, depthTest: false })
    );
    const meshHalo = new THREE.Mesh(
      new THREE.RingGeometry(0.09, 0.145, 24),
      new THREE.MeshBasicMaterial({
        color: 0x4ade80,
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
        depthTest: false
      })
    );
    meshHalo.rotation.x = -Math.PI / 2;
    meshCore.renderOrder = 26;
    meshHalo.renderOrder = 26;
    this.aidGearMeshMarker.add(meshCore, meshHalo);
    this.aidGearMeshMarker.visible = false;

    this.aidGroup.add(
      this.aidLocalGrid,
      this.aidFootprintFill,
      this.aidFootprintLine,
      this.aidCrossLine,
      this.aidDropLine,
      this.aidDropRing,
      this.aidGearMeshMarker
    );
    this.aidGroup.visible = false;
    this.fxRoot.add(this.aidGroup);
  }

  /** Update or hide all 3D precision placement aids (zero allocations per call) */
  setPlacementAid(aid: PlacementAidState | null) {
    if (!aid) {
      if (this.aidGroup.visible) this.renderDirty = true;
      this.aidGroup.visible = false;
      return;
    }
    this.renderDirty = true;
    this.aidGroup.visible = true;
    const baseSurfaceY = aid.surfaceY + 0.012;
    const accent = aid.axisLock ? 0xf59e0b : 0x38bdf8;

    // Local 1-pitch reference grid (only in free space; hidden when snapped cleanly to breadboard holes)
    this.aidLocalGrid.visible = !aid.onBoard;
    if (!aid.onBoard) {
      this.aidLocalGrid.position.set(
        Math.round(aid.cx / PITCH) * PITCH,
        aid.surfaceY + 0.006,
        Math.round(aid.cz / PITCH) * PITCH
      );
    }

    // Footprint projection outline + fill + center crosshair
    this.aidFootprintLine.visible = !aid.onBoard;
    this.aidFootprintFill.visible = !aid.onBoard;
    this.aidCrossLine.visible = !aid.onBoard;
    if (!aid.onBoard) {
      const fw = Math.max(0.28, aid.w);
      const fd = Math.max(0.28, aid.d);
      this.aidFootprintLineMat.color.setHex(accent);
      this.aidFootprintFillMat.color.setHex(accent);
      this.aidFootprintLine.scale.set(fw, 1, fd);
      this.aidFootprintLine.position.set(aid.cx, baseSurfaceY, aid.cz);
      this.aidFootprintFill.scale.set(fw, 1, fd);
      this.aidFootprintFill.position.set(aid.cx, baseSurfaceY - 0.002, aid.cz);
      this.aidCrossLine.position.set(aid.cx, baseSurfaceY + 0.004, aid.cz);
    }

    // Vertical drop anchor line whenever component sits above the reference surface
    const elevated = !aid.onBoard && aid.partY > aid.surfaceY + 0.04;
    this.aidDropLine.visible = elevated;
    this.aidDropRing.visible = elevated;
    if (elevated) {
      const attr = this.aidDropLine.geometry.getAttribute('position') as THREE.BufferAttribute;
      attr.setXYZ(0, aid.cx, baseSurfaceY, aid.cz);
      attr.setXYZ(1, aid.cx, aid.partY, aid.cz);
      attr.needsUpdate = true;
      this.aidDropRing.position.set(aid.cx, baseSurfaceY + 0.003, aid.cz);
    }

    // Smart Guides alignment lines (up to 2: X and Z)
    for (let i = 0; i < this.aidGuideLines.length; i++) {
      const slot = this.aidGuideLines[i];
      const g = aid.guides[i];
      if (!g) {
        slot.line.visible = false;
        continue;
      }
      slot.line.visible = true;
      slot.mat.color.setHex(g.color ?? 0x22d3ee);
      const attr = slot.line.geometry.getAttribute('position') as THREE.BufferAttribute;
      const gy = g.y + 0.016;
      if (g.axis === 'x') {
        attr.setXYZ(0, g.coord, gy, g.from);
        attr.setXYZ(1, g.coord, gy, g.to);
      } else {
        attr.setXYZ(0, g.from, gy, g.coord);
        attr.setXYZ(1, g.to, gy, g.coord);
      }
      attr.needsUpdate = true;
    }

    // Gear external meshing emerald beacon
    if (aid.gearMeshPoint) {
      this.aidGearMeshMarker.visible = true;
      this.aidGearMeshMarker.position.set(aid.gearMeshPoint.x, aid.gearMeshPoint.y, aid.gearMeshPoint.z);
    } else {
      this.aidGearMeshMarker.visible = false;
    }
  }

  /** Set active workplane elevation (updates BOTH the visible reference grid and default drag plane) */
  setWorkPlaneY(y: number) {
    this.renderDirty = true;
    this.activeWorkY = y;
    this.groundPlane.constant = -y;
    this.workPlaneGroup.position.y = y;
    this.workPlaneGroup.visible = y > 0.05;
    const isLayer3 = y >= LAYER_HEIGHT * 1.5;
    this.workPlaneGridL2.group.visible = !isLayer3;
    this.workPlaneGridL3.group.visible = isLayer3;
    this.workPlaneSheetMat.color.setHex(isLayer3 ? 0x818cf8 : 0x38bdf8);
  }

  /** Temporarily override ONLY the invisible math raycast plane during drag (never flickers the visible grid!) */
  setDragPlaneY(y: number | null) {
    this.groundPlane.constant = -(y ?? this.activeWorkY);
  }

  getWorkPlaneY(): number {
    return this.activeWorkY;
  }

  private setupOverlayHelpers() {
    // 3 InstancedMeshes (free green / valid orange / blocked red) = max 3 draw calls for 830-hole rails & 16-pin DIP ICs!
    const dotGeo = new THREE.RingGeometry(0.055, 0.105, 16);
    dotGeo.rotateX(-Math.PI / 2);
    const makeRingInst = (color: number, opacity: number, cap: number, renderOrder: number) => {
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity,
        side: THREE.DoubleSide,
        depthTest: true,
        depthWrite: false
      });
      const inst = new THREE.InstancedMesh(dotGeo, mat, cap);
      inst.count = 0;
      inst.visible = false;
      inst.frustumCulled = false;
      inst.renderOrder = renderOrder;
      this.busHighlightGroup.add(inst);
      return { mat, inst };
    };
    const freeRing = makeRingInst(0x4ade80, 0.94, this.busHighlightCap, 22);
    this.busHighlightMat = freeRing.mat;
    this.busHighlightInst = freeRing.inst;

    const pinRing = makeRingInst(0xf97316, 0.98, this.pinHoleHighlightCap, 23);
    this.pinHoleHighlightMat = pinRing.mat;
    this.pinHoleHighlightInst = pinRing.inst;

    const blockedRing = makeRingInst(0xf43f5e, 0.96, this.blockedHoleHighlightCap, 24);
    this.blockedHoleHighlightMat = blockedRing.mat;
    this.blockedHoleHighlightInst = blockedRing.inst;

    // 3D CAD corner-bracket selection frame (Edit mode)
    const barGeo = new THREE.BoxGeometry(1, 1, 1);
    const barMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        for (const sz of [-1, 1]) {
          for (const axis of ['x', 'y', 'z'] as const) {
            const m = new THREE.Mesh(barGeo, barMat);
            this.selectionGroup.add(m);
            this.selectionBars.push({ mesh: m, sx, sy, sz, axis });
          }
        }
      }
    }
    const padGeo = new THREE.PlaneGeometry(1, 1);
    padGeo.rotateX(-Math.PI / 2);
    this.selectionBasePad = new THREE.Mesh(
      padGeo,
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.1,
        side: THREE.DoubleSide,
        depthWrite: false
      })
    );
    this.selectionGroup.add(this.selectionBasePad);
    this.selectionGroup.visible = false;
    this.fxRoot.add(this.selectionGroup);

    // Soft glowing base spotlight pad (Observation mode)
    const haloGeo = new THREE.PlaneGeometry(1, 1);
    haloGeo.rotateX(-Math.PI / 2);
    this.probeHaloMesh = new THREE.Mesh(
      haloGeo,
      new THREE.MeshBasicMaterial({
        map: this.assets.probeHaloTex,
        color: 0x2dd4bf,
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
        depthWrite: false
      })
    );
    this.probeHaloMesh.renderOrder = 12;
    this.probeHaloMesh.visible = false;
    this.fxRoot.add(this.probeHaloMesh);

    // Compact circular snap ring for free desk pins (breadboard holes use flush bus rings directly — no big square!)
    const reticleGeo = new THREE.RingGeometry(0.056, 0.104, 24);
    reticleGeo.rotateX(-Math.PI / 2);
    this.wireTargetReticle = new THREE.Mesh(
      reticleGeo,
      new THREE.MeshBasicMaterial({
        color: 0x22c55e,
        transparent: true,
        opacity: 0.96,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false
      })
    );
    this.wireTargetReticle.renderOrder = 30;
    this.wireTargetReticle.visible = false;
    this.fxRoot.add(this.wireTargetReticle);

    // Live Dupont plugs for previewing new wires & re-plugging existing wires (male & female)
    const buildMalePreviewPlug = (
      housingMat: THREE.MeshStandardMaterial,
      bootMat: THREE.MeshStandardMaterial,
      targetGrp: THREE.Group
    ) => {
      const pin = new THREE.Mesh(this.assets.dupontPinGeo, this.assets.dupontPinMat);
      const housing = new THREE.Mesh(this.assets.dupontPlugGeo, housingMat);
      housing.position.set(0, DUPONT_HOUSING_CENTER_Y, 0);
      const boot = new THREE.Mesh(this.assets.dupontBootGeo, bootMat);
      boot.position.set(0, DUPONT_BOOT_CENTER_Y, 0);
      targetGrp.add(pin, housing, boot);
      targetGrp.visible = false;
      this.fxRoot.add(targetGrp);
    };
    const buildSolderPreviewJoint = (bootMat: THREE.MeshStandardMaterial, targetGrp: THREE.Group) => {
      const bead = new THREE.Mesh(
        this.assets.solderBeadGeo,
        new THREE.MeshStandardMaterial({ color: 0xdbeafe, roughness: 0.2, metalness: 0.92 })
      );
      const sleeve = new THREE.Mesh(this.assets.solderSleeveGeo, bootMat);
      sleeve.position.set(0, 0.048, 0);
      targetGrp.add(bead, sleeve);
      targetGrp.visible = false;
      this.fxRoot.add(targetGrp);
    };
    buildMalePreviewPlug(this.previewPlugHousingMat, this.previewPlugBootMat, this.previewPlugGroup);
    buildMalePreviewPlug(
      new THREE.MeshStandardMaterial({ color: 0x232e3f, roughness: 0.44, metalness: 0.15 }),
      this.previewStartPlugBootMat,
      this.previewStartPlugGroup
    );
    buildSolderPreviewJoint(this.previewFemaleBootMat, this.previewFemalePlugGroup);
    buildSolderPreviewJoint(this.previewStartFemaleBootMat, this.previewStartFemaleGroup);
  }

  resize(w: number, h: number) {
    if (w <= 0 || h <= 0 || (w === this.viewportWidth && h === this.viewportHeight)) return;
    this.renderDirty = true;
    this.viewportWidth = w;
    this.viewportHeight = h;
    const aspect = w / h;
    this.perspectiveCamera.aspect = aspect;
    this.perspectiveCamera.updateProjectionMatrix();
    this.topCamera.left = -aspect;
    this.topCamera.right = aspect;
    this.topControls.minZoom = 1 / (1.08 * Math.max(WORKBENCH_HALF_D, WORKBENCH_HALF_W / aspect));
    const animation = this.cameraAnimationInterrupted ? null : this.camAnim;
    if (animation?.kind === 'top-fit') {
      this.topControls.minZoom = Math.min(this.topControls.minZoom, this.topCamera.zoom);
    }
    this.topControls.maxZoom = 1 / (this.perspectiveControls.minDistance * this.perspectiveHalfSpanPerUnit());
    this.topCamera.zoom = THREE.MathUtils.clamp(this.topCamera.zoom, this.topControls.minZoom, this.topControls.maxZoom);
    this.topCamera.updateProjectionMatrix();
    this.renderer.setSize(w, h);

    if (this.isBlendingTopProjection()) {
      this.blendTopProjection(this.controls.getDistance(), this.topProjectionMix, this.topProjectionZoom);
    }
    if (animation?.frameBounds) {
      const duration = Math.max(0.16, animation.duration - animation.elapsed);
      if (animation.kind === 'top-fit') {
        this.frameTopView(animation.frameBounds, animation.endTarget, duration);
      } else {
        const direction = new THREE.Vector3().setFromSpherical(animation.endSph).normalize();
        this.framePerspective(animation.frameBounds, animation.endTarget, direction, duration);
      }
    }
  }

  private perspectiveHalfSpanPerUnit(): number {
    return Math.tan(THREE.MathUtils.degToRad(this.perspectiveCamera.fov * 0.5));
  }

  private setTopView(active: boolean) {
    this.renderDirty = true;
    const inputEnabled = this.controls.enabled;
    this.controls.enabled = false;
    this.topView = active;
    this.controls.enabled = inputEnabled;
    this.controls.update();
    this.camera.updateMatrixWorld();
  }

  private usePerspectiveView() {
    if (!this.topView) return;
    const dist = 1 / (this.topCamera.zoom * this.perspectiveHalfSpanPerUnit());
    this.allowPerspectiveDistance(dist);
    const target = this.perspectiveControls.target.copy(this.topControls.target);
    this.perspectiveCamera.position.copy(target).add(this.scratchOffset.set(0, dist, 0));
    this.setTopView(false);
  }

  private enterTopView(target: THREE.Vector3, dist: number) {
    this.allowPerspectiveDistance(dist);
    this.topControls.target.copy(target);
    this.topCamera.position.copy(target).y += dist;
    this.topCamera.zoom = this.topZoomForDistance(dist);
    this.topCamera.updateProjectionMatrix();
    this.setTopView(true);
  }

  private topZoomForDistance(dist: number): number {
    return THREE.MathUtils.clamp(
      1 / (dist * this.perspectiveHalfSpanPerUnit()),
      this.topControls.minZoom,
      this.topControls.maxZoom
    );
  }

  private blendTopProjection(dist: number, mix: number, zoom: number) {
    const camera = this.perspectiveCamera;
    const top = this.topCamera;
    const orthographic = this.topProjectionScratch.makeOrthographic(
      top.left / zoom, top.right / zoom, top.top / zoom, top.bottom / zoom,
      top.near, top.far, top.coordinateSystem
    );
    // Match the two projections' homogeneous scale at the orbit target before blending.
    camera.updateProjectionMatrix();
    const perspective = camera.projectionMatrix.multiplyScalar(1 / dist);
    for (let i = 0; i < perspective.elements.length; i++) {
      perspective.elements[i] = THREE.MathUtils.lerp(perspective.elements[i], orthographic.elements[i], mix);
    }
    camera.projectionMatrixInverse.copy(perspective).invert();
    this.topProjectionMix = mix;
    this.topProjectionZoom = zoom;
  }

  private stopCameraAnimation() {
    if (this.isBlendingTopProjection()) this.perspectiveCamera.updateProjectionMatrix();
    this.topProjectionMix = 0;
    this.camAnim = null;
    this.orbitProjection = null;
    this.cameraAnimationInterrupted = false;
  }

  private isBlendingTopProjection(): boolean {
    return this.topProjectionMix > 0;
  }

  private clearOrbitInertia() {
    const controls = this.perspectiveControls;
    const position = this.perspectiveCamera.position.clone();
    const target = controls.target.clone();
    const damping = controls.enableDamping;
    // Let OrbitControls consume and clear pending deltas, then restore the visible pose.
    controls.enableDamping = false;
    controls.update();
    this.perspectiveCamera.position.copy(position);
    controls.target.copy(target);
    controls.update();
    controls.enableDamping = damping;
  }

  resetCameraHome() {
    const target = new THREE.Vector3(0, WORKBENCH_GRID_OFFSET_Y, 0);
    this.framePerspective(HOME_FRAME, target, HOME_DIRECTION);
  }

  fitCameraToCircuit(view: 'current' | 'home' = 'current') {
    const box = new THREE.Box3();
    this.compRoot.updateMatrixWorld(true);
    this.wireRoot.updateMatrixWorld(true);
    this.compNodes.forEach((node) => {
      for (const m of node.bodyMeshes) {
        if (m.visible) box.expandByObject(m);
      }
      for (const mesh of node.pinMeshes) {
        if (mesh.visible) box.expandByObject(mesh);
      }
    });
    this.wireNodes.forEach((wn) => {
      if (wn.normalMesh.visible) box.expandByObject(wn.normalMesh);
      if (wn.fromPlug.group.visible) box.expandByObject(wn.fromPlug.group);
      if (wn.toPlug.group.visible) box.expandByObject(wn.toPlug.group);
    });
    for (const post of this.busPosts) {
      if (post.group.visible) box.expandByObject(post.group);
    }

    if (box.isEmpty()) {
      this.resetCameraHome();
      return;
    }

    const target = box.getCenter(new THREE.Vector3());
    if (view === 'current' && this.topView) {
      this.frameTopView(box, target);
      return;
    }

    const direction = view === 'home' ? HOME_DIRECTION : this.camera.getWorldDirection(new THREE.Vector3()).negate();
    this.framePerspective(box, target, direction);
  }

  private frameTopView(bounds: THREE.Box3, target: THREE.Vector3, duration = 0.3) {
    const top = this.topCamera;
    const width = bounds.max.x - bounds.min.x;
    const depth = bounds.max.z - bounds.min.z;
    const zoom = CAMERA_FRAME_FILL / Math.max(width / (top.right - top.left), depth / (top.top - top.bottom));
    this.topControls.minZoom = Math.min(this.topControls.minZoom, zoom);
    const startDistance = this.topControls.getDistance();
    const endDistance = Math.max(startDistance, bounds.max.y - target.y + 1);
    this.extendCameraFarPlane(top, endDistance + target.y - bounds.min.y + 1);
    this.stopCameraAnimation();
    this.camAnim = {
      kind: 'top-fit',
      startTarget: this.topControls.target.clone(),
      endTarget: target,
      startZoom: top.zoom,
      endZoom: Math.min(this.topControls.maxZoom, zoom),
      startDistance,
      endDistance,
      elapsed: 0,
      duration,
      frameBounds: bounds
    };
  }

  private extendCameraFarPlane(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, far: number) {
    if (far <= camera.far) return;
    camera.far = far;
    if (camera !== this.perspectiveCamera || !this.isBlendingTopProjection()) camera.updateProjectionMatrix();
  }

  private allowPerspectiveDistance(distance: number, depth = 0) {
    this.perspectiveControls.maxDistance = Math.max(this.perspectiveControls.maxDistance, distance);
    const far = distance + depth + 20;
    this.extendCameraFarPlane(this.perspectiveCamera, far);
    // The top view also uses the orbit radius as its height, including while the projections blend.
    this.extendCameraFarPlane(this.topCamera, far);
  }

  private framePerspective(bounds: THREE.Box3, target: THREE.Vector3, direction: THREE.Vector3, duration = 0.3) {
    const camera = this.perspectiveCamera;
    const distance = Math.max(this.perspectiveControls.minDistance, perspectiveFrameDistance(bounds, target, direction, camera));
    this.allowPerspectiveDistance(distance, bounds.getSize(new THREE.Vector3()).length());
    const endSph = new THREE.Spherical().setFromVector3(direction.clone().multiplyScalar(distance));
    this.startSphericalCamAnim(endSph, target, duration, false, bounds);
  }

  /** Smoothly animate camera along a spherical orbit arc to a unit viewing direction (never dives through target!) */
  animateCameraToDirection(dir: THREE.Vector3) {
    const endTarget = this.controls.target.clone();
    const curDist = this.topView
      ? 1 / (this.topCamera.zoom * this.perspectiveHalfSpanPerUnit())
      : this.controls.getDistance();
    const dist = Math.max(curDist, 5.5);
    const endSph = new THREE.Spherical().setFromVector3(dir.clone().normalize().multiplyScalar(dist));
    const toTop = dir.y === 1;
    if (toTop) endTarget.set(0, this.activeWorkY + WORKBENCH_GRID_OFFSET_Y, 0);
    endSph.phi = THREE.MathUtils.clamp(endSph.phi, toTop ? 1e-6 : 0.04, Math.PI * 0.96);
    this.startSphericalCamAnim(endSph, endTarget, 0.28, toTop);
  }

  private startSphericalCamAnim(
    endSph: THREE.Spherical,
    endTarget: THREE.Vector3,
    duration: number,
    topViewOnFinish = false,
    frameBounds?: THREE.Box3
  ) {
    const startTopMix = this.topView ? 1 : this.topProjectionMix;
    const startTopZoom = this.topView ? this.topCamera.zoom : this.topProjectionZoom;
    this.stopCameraAnimation();
    this.usePerspectiveView();
    this.clearOrbitInertia();
    const startOffset = new THREE.Vector3().subVectors(this.camera.position, this.controls.target);
    const startSph = new THREE.Spherical().setFromVector3(startOffset);
    // Shortest-arc azimuth delta in [-PI, PI]
    let dTheta = endSph.theta - startSph.theta;
    while (dTheta > Math.PI) dTheta -= Math.PI * 2;
    while (dTheta < -Math.PI) dTheta += Math.PI * 2;
    this.camAnim = {
      kind: 'perspective',
      startSph,
      endSph,
      dTheta,
      startTarget: this.controls.target.clone(),
      endTarget,
      elapsed: 0,
      duration,
      topViewOnFinish,
      startTopMix,
      startTopScale: startTopMix > 0 ? startTopZoom * startSph.radius * this.perspectiveHalfSpanPerUnit() : 1,
      frameBounds
    };
    if (startTopMix > 0) this.blendTopProjection(startSph.radius, startTopMix, startTopZoom);
  }

  /** Orbit around the current target for direct camera gestures. */
  orbitByDelta(dAzimuth: number, dPolar: number) {
    if (this.camAnim) this.stopCameraAnimation();
    if (this.topView) {
      const zoom = this.topCamera.zoom;
      this.usePerspectiveView();
      this.clearOrbitInertia();
      this.orbitProjection = { zoom, elapsed: 0 };
      this.blendTopProjection(this.controls.getDistance(), 1, zoom);
    }
    this.scratchOffset.subVectors(this.camera.position, this.controls.target);
    this.scratchSpherical.setFromVector3(this.scratchOffset);
    this.scratchSpherical.theta -= dAzimuth;
    this.scratchSpherical.phi = THREE.MathUtils.clamp(
      this.scratchSpherical.phi - dPolar,
      0.04,
      Math.PI * 0.96
    );
    this.scratchOffset.setFromSpherical(this.scratchSpherical);
    this.camera.position.copy(this.controls.target).add(this.scratchOffset);
    this.controls.update();
  }

  setThermalMode(enabled: boolean) {
    if (this.thermalMode !== enabled) this.renderDirty = true;
    this.thermalMode = enabled;
  }

  setXrayMode(enabled: boolean) {
    if (this.xrayMode !== enabled) this.renderDirty = true;
    this.xrayMode = enabled;
  }

  setStudioTheme(theme: StudioTheme) {
    this.renderDirty = true;
    this.studioEnv.setTheme(theme);
  }

  projectToCanvas(
    worldPos: THREE.Vector3,
    canvasW?: number,
    canvasH?: number
  ): { x: number; y: number; visible: boolean } {
    this.scratchPos.copy(worldPos).project(this.camera);
    const w = canvasW ?? this.renderer.domElement.clientWidth;
    const h = canvasH ?? this.renderer.domElement.clientHeight;
    return {
      x: (this.scratchPos.x * 0.5 + 0.5) * w,
      y: (-this.scratchPos.y * 0.5 + 0.5) * h,
      visible: this.scratchPos.z > -1 && this.scratchPos.z < 1
    };
  }

  getComponentPinWorldPos(compUid: string, pinId: string): THREE.Vector3 | null {
    return this.compNodes.get(compUid)?.pinAnchors.get(pinId)?.worldPos ?? null;
  }

  getComponentPinAnchors(compUid: string): { pinId: string; worldPos: THREE.Vector3 }[] {
    const node = this.compNodes.get(compUid);
    if (!node) return [];
    const list: { pinId: string; worldPos: THREE.Vector3 }[] = [];
    node.pinAnchors.forEach((a, pinId) => list.push({ pinId, worldPos: a.worldPos }));
    return list;
  }

  private getBodyWorldCenterXZ(node: Comp3DNode): { x: number; z: number } {
    const spec = getCatalogItem(node.modelId);
    const bc = spec.bodyCenter;
    if (!bc) return { x: node.group.position.x, z: node.group.position.z };
    const rotQ = Math.round((-node.group.rotation.y / (Math.PI / 2)) % 4);
    const [rx, rz] = rotateGridOffset(bc.x, bc.z, rotQ);
    return { x: node.group.position.x + rx, z: node.group.position.z + rz };
  }

  /** Live visual dimensions (accounts for parametric gear teeth, axle length & resizable carriers) */
  private getCompVisualBox(node: Comp3DNode): { w: number; h: number; d: number; centerY: number } {
    const spec = getCatalogItem(node.modelId);
    const comp = this.compDataMap.get(node.uid);
    if (spec.kind === 'gear') {
      const teeth = comp ? getGearTeeth(comp) : 24;
      const outerR = getGearOuterRadius(teeth);
      const outerD = outerR * 2;
      return {
        w: spec.size.w,
        h: outerD,
        d: outerD,
        centerY: node.baseY + getGearHubLocalY(teeth, node.baseY)
      };
    }
    if (spec.kind === 'axle') {
      const rodLen = comp ? getAxleWorldLength(comp) : spec.size.d;
      const h = Math.max(0.28, spec.size.h);
      return { w: spec.size.w, h, d: rodLen, centerY: node.baseY + AXLE_HUB_LOCAL_Y };
    }
    if (spec.kind === 'chassis') {
      const dims = comp ? getCarrierDimensions(comp) : { w: spec.size.w, d: spec.size.d };
      return {
        w: dims.w,
        h: Math.max(0.28, CHASSIS_PLATE_THICK),
        d: dims.d,
        centerY: node.baseY + CHASSIS_CLEARANCE_Y + CHASSIS_PLATE_THICK * 0.5
      };
    }
    if (spec.kind === 'deck') {
      const dims = comp ? getCarrierDimensions(comp) : { w: spec.size.w, d: spec.size.d };
      const h = Math.max(0.28, spec.size.h);
      return { w: dims.w, h, d: dims.d, centerY: node.baseY + h * 0.5 };
    }
    const h = Math.max(0.28, spec.size.h);
    return { w: spec.size.w, h, d: spec.size.d, centerY: node.baseY + h * 0.5 };
  }

  getComponentTopAnchor(compUid: string): THREE.Vector3 | null {
    const node = this.compNodes.get(compUid);
    if (!node) return null;
    const vb = this.getCompVisualBox(node);
    const ctr = this.getBodyWorldCenterXZ(node);
    const topY = Math.max(node.baseY + 0.42, vb.centerY + vb.h * 0.5) + 0.28;
    return new THREE.Vector3(ctr.x, topY, ctr.z);
  }

  private setComponentPose(node: Comp3DNode, comp: SimComponentInstance, baseY: number) {
    const rotation = -comp.rotQuarter * Math.PI / 2;
    if (node.group.position.x === comp.x && node.group.position.z === comp.z &&
        node.baseY === baseY && node.group.rotation.y === rotation) return;
    const lift = node.group.position.y - node.baseY;
    node.baseY = baseY;
    node.group.position.set(comp.x, baseY + lift, comp.z);
    node.group.rotation.y = rotation;
    if (node.rotorGroup && getCatalogItem(comp.modelId).kind === 'gear') {
      node.rotorGroup.position.y = getGearHubLocalY(getGearTeeth(comp), baseY);
    }
    node.group.updateMatrixWorld(true);
    for (const pin of node.pinAnchors.values()) {
      pin.worldPos.copy(pin.localPos).applyMatrix4(node.group.matrixWorld);
      pin.worldPos.y -= lift;
    }
  }

  private updateMotorWheelAdapters(components: SimComponentInstance[]) {
    collectMotorWheelAdapters(components, (uid) => this.compNodes.get(uid)?.baseY, this.motorWheelAdapters);
    for (const node of this.compNodes.values()) {
      if (node.motorWheelAdapter) node.motorWheelAdapter.visible = this.motorWheelAdapters.has(node.uid);
    }
  }

  hasMotorWheelAdapter(wheelUid: string): boolean {
    for (const uid of this.motorWheelAdapters.values()) {
      if (uid === wheelUid) return true;
    }
    return false;
  }

  isMotorMountedToWheel(motorUid: string): boolean {
    return this.motorWheelAdapters.has(motorUid);
  }

  private updatePlacementPoses(components: SimComponentInstance[]) {
    this.renderDirty = true;
    const boards = components.filter((comp) => getCatalogItem(comp.modelId).kind === 'breadboard');
    for (const comp of components) {
      const node = this.compNodes.get(comp.uid);
      if (node) this.setComponentPose(node, comp, resolveComponentBaseY(comp, boards));
    }
    this.updateMotorWheelAdapters(components);
  }

  private clearPlacementPreview() {
    if (!this.placementWirePreview) return;
    const { lines } = this.placementWirePreview;
    lines.removeFromParent();
    lines.geometry.dispose();
    lines.material.dispose();
    this.placementWirePreview = null;
  }

  /** Restore the committed layout after a draft without rerouting its wires. */
  restoreCircuitPlacement(components: SimComponentInstance[]) {
    this.clearPlacementPreview();
    this.compDataMap.clear();
    for (const comp of components) this.compDataMap.set(comp.uid, comp);
    this.updatePlacementPoses(components);
  }

  /**
   * Move existing meshes during a draft. Full geometry and obstacle routing are
   * rebuilt when the committed placement changes.
   */
  previewCircuitPlacement(components: SimComponentInstance[], committed: SimComponentInstance[]) {
    if (!this.placementWirePreview && this.wireNodes.size > 0) {
      const endpoints = new Map<string, { from: THREE.Vector3; to: THREE.Vector3 }>();
      const committedByUid = new Map(committed.map((comp) => [comp.uid, comp]));
      for (const wire of this.wireNodes.values()) {
        const from = this.getEndpointAnchor(wire.spec.from, committedByUid);
        const to = this.getEndpointAnchor(wire.spec.to, committedByUid);
        if (from && to) endpoints.set(wire.uid, { from: from.clone(), to: to.clone() });
      }
      const geometry = new THREE.BufferGeometry();
      const vertexCount = endpoints.size * 6;
      for (const name of ['position', 'color']) {
        geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(vertexCount * 3), 3)
          .setUsage(THREE.DynamicDrawUsage));
      }
      geometry.setAttribute('lineDistance', new THREE.BufferAttribute(new Float32Array(vertexCount), 1)
        .setUsage(THREE.DynamicDrawUsage));
      const lines = new THREE.LineSegments(geometry, new THREE.LineDashedMaterial({
        vertexColors: true, dashSize: 0.16, gapSize: 0.07
      }));
      lines.frustumCulled = false;
      this.fxRoot.add(lines);
      this.placementWirePreview = { lines, endpoints, affected: new Set() };
    }

    this.updatePlacementPoses(components);

    const preview = this.placementWirePreview;
    if (!preview) return;
    const { lines, endpoints, affected } = preview;
    const positions = lines.geometry.getAttribute('position') as THREE.BufferAttribute;
    const colors = lines.geometry.getAttribute('color') as THREE.BufferAttribute;
    const distances = lines.geometry.getAttribute('lineDistance') as THREE.BufferAttribute;
    affected.clear();
    let vertex = 0;
    for (const wire of this.wireNodes.values()) {
      const original = endpoints.get(wire.uid);
      const from = this.getEndpointAnchor(wire.spec.from, this.compDataMap);
      const to = this.getEndpointAnchor(wire.spec.to, this.compDataMap);
      if (!original || !from || !to ||
          (from.distanceToSquared(original.from) < 1e-8 && to.distanceToSquared(original.to) < 1e-8)) continue;
      affected.add(wire.uid);
      const bridgeY = Math.max(from.y, to.y) + WIRE_BASE_CLEARANCE;
      positions.setXYZ(vertex, from.x, from.y, from.z);
      positions.setXYZ(vertex + 1, from.x, bridgeY, from.z);
      positions.setXYZ(vertex + 2, from.x, bridgeY, from.z);
      positions.setXYZ(vertex + 3, to.x, bridgeY, to.z);
      positions.setXYZ(vertex + 4, to.x, bridgeY, to.z);
      positions.setXYZ(vertex + 5, to.x, to.y, to.z);
      const rise = bridgeY - from.y;
      const spanEnd = rise + Math.hypot(to.x - from.x, to.z - from.z);
      distances.setX(vertex, 0);
      distances.setX(vertex + 1, rise);
      distances.setX(vertex + 2, rise);
      distances.setX(vertex + 3, spanEnd);
      distances.setX(vertex + 4, spanEnd);
      distances.setX(vertex + 5, spanEnd + bridgeY - to.y);
      const color = this.scratchColorA.setHex(wire.spec.color);
      for (let i = 0; i < 6; i++) colors.setXYZ(vertex + i, color.r, color.g, color.b);
      vertex += 6;
    }
    lines.visible = vertex > 0;
    lines.geometry.setDrawRange(0, vertex);
    if (vertex > 0) {
      for (const attribute of [positions, colors, distances]) {
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(0, vertex * attribute.itemSize);
        attribute.needsUpdate = true;
      }
    }
  }

  /** Rebuild committed 3D geometry and routes. */
  syncCircuitGeometry(components: SimComponentInstance[], wires: SimWireInstance[]) {
    this.renderDirty = true;
    this.clearPlacementPreview();
    // Preserve live animation angles, separate solid/acrylic opacities & wire flow phases across geometry rebuilds
    // so dragging across grid steps NEVER flashes solid parts (or deck brass standoffs during bottom-view)!
    const prevCompState = new Map<
      string,
      {
        shaftX?: number;
        rotor?: number;
        switchZ?: number;
        bodyOpacity?: number;
        acrylicOpacity?: number;
        liftOffset?: number;
      }
    >();
    this.compNodes.forEach((n, uid) => {
      let bodyOpacity: number | undefined;
      let acrylicOpacity: number | undefined;
      for (const m of n.bodyMeshes) {
        const rawMat = Array.isArray(m.material) ? m.material[0] : m.material;
        if (!(rawMat instanceof THREE.MeshStandardMaterial) || rawMat === n.ledDomeMat) continue;
        if (m.userData.isAcrylicPlate) {
          if (acrylicOpacity === undefined) acrylicOpacity = rawMat.opacity;
        } else if (!m.userData.isCarrierTrim) {
          if (bodyOpacity === undefined) bodyOpacity = rawMat.opacity;
        }
      }
      if (bodyOpacity === undefined && n.ledDomeMat) bodyOpacity = n.ledDomeMat.opacity;
      prevCompState.set(uid, {
        shaftX: n.motorShaft?.rotation.x,
        rotor: n.rotorGroup ? (n.rotorAxis === 'z' ? n.rotorGroup.rotation.z : n.rotorGroup.rotation.x) : undefined,
        switchZ: n.switchActuator?.rotation.z,
        bodyOpacity,
        acrylicOpacity,
        liftOffset: Math.max(0, n.group.position.y - n.baseY)
      });
    });
    const prevCompNodes = this.compNodes;
    const prevWireNodes = this.wireNodes;
    const prevWireVisuals = this.wireVisuals;
    for (const { group } of prevWireVisuals.values()) group.removeFromParent();
    disposeGroupChildren(this.wireRoot, this.assets.sharedSet);
    this.compNodes = new Map();
    this.compDataMap.clear();
    const aliveUids = new Set(components.map((c) => c.uid));
    this.mcuFlashPulseUntil.forEach((_, uid) => {
      if (!aliveUids.has(uid)) this.mcuFlashPulseUntil.delete(uid);
    });
    this.wireNodes = new Map();
    this.wireVisuals = new Map();
    this.busPosts = [];
    this.pinHitMeshes = [];
    this.compHitMeshes = [];
    this.boardHitMeshes = [];
    this.boardPickHits.length = 0;
    this.wireHitMeshes = [];
    this.wirePlugHitMeshes = [];

    const boards = components.filter((c) => getCatalogItem(c.modelId).kind === 'breadboard');
    for (const comp of components) {
      this.compDataMap.set(comp.uid, comp);
      const spec = getCatalogItem(comp.modelId);
      const baseY = resolveComponentBaseY(comp, boards);
      const isPluggedOnBoard = hasPinPluggedOnBoard(comp, boards);
      const deckPosts = spec.kind === 'deck' ? resolveDeckPostPositions(comp, components) : undefined;
      const geometryKey = JSON.stringify([
        comp.modelId, isPluggedOnBoard, comp.customValue, comp.customSize, deckPosts,
        spec.kind === 'gear' ? getGearHubLocalY(getGearTeeth(comp), baseY) : null
      ]);
      const oldNode = prevCompNodes.get(comp.uid);
      const reused = oldNode !== undefined && this.compGeometryKeys.get(oldNode) === geometryKey;
      const node = reused ? oldNode : buildComponentNode(comp, spec, baseY, isPluggedOnBoard, this.assets, deckPosts);
      if (reused) {
        this.setComponentPose(node, comp, baseY);
        prevCompNodes.delete(comp.uid);
      } else {
        this.compGeometryKeys.set(node, geometryKey);
        this.compRoot.add(node.group);
      }
      const prev = !reused && oldNode?.modelId === comp.modelId ? prevCompState.get(comp.uid) : undefined;
      if (prev) {
        if (prev.liftOffset && prev.liftOffset > 1e-4) {
          node.group.position.y = baseY + prev.liftOffset;
        }
        if (node.motorShaft && prev.shaftX !== undefined) node.motorShaft.rotation.x = prev.shaftX;
        if (node.rotorGroup && prev.rotor !== undefined) {
          if (node.rotorAxis === 'z') node.rotorGroup.rotation.z = prev.rotor;
          else node.rotorGroup.rotation.x = prev.rotor;
        }
        if (node.switchActuator && prev.switchZ !== undefined) node.switchActuator.rotation.z = prev.switchZ;
        if ((prev.bodyOpacity !== undefined || prev.acrylicOpacity !== undefined) && spec.kind !== 'breadboard') {
          const isChassis = spec.kind === 'chassis' || spec.kind === 'deck';
          for (const m of node.bodyMeshes) {
            const isAcrylicMesh = isChassis && Boolean(m.userData.isAcrylicPlate);
            const targetMeshOp = isAcrylicMesh
              ? (prev.acrylicOpacity ?? 0.52)
              : prev.bodyOpacity;
            if (targetMeshOp === undefined) continue;
            const mats = Array.isArray(m.material) ? m.material : [m.material];
            for (const rawMat of mats) {
              if (!(rawMat instanceof THREE.MeshStandardMaterial)) continue;
              const isLedDome = rawMat === node.ledDomeMat;
              rawMat.opacity = targetMeshOp;
              rawMat.transparent = targetMeshOp < 0.99 || isLedDome || isAcrylicMesh;
              rawMat.depthWrite = isAcrylicMesh ? false : isLedDome ? targetMeshOp >= 0.6 : targetMeshOp >= 0.55;
            }
          }
        }
      }
      this.compNodes.set(comp.uid, node);
      this.boardHitMeshes.push(...node.hitMeshes.boardHitMeshes);
      this.compHitMeshes.push(...node.hitMeshes.compHitMeshes);
      this.pinHitMeshes.push(...node.hitMeshes.pinHitMeshes);
    }
    for (const { group } of prevCompNodes.values()) {
      group.removeFromParent();
      disposeGroupChildren(group, this.assets.sharedSet);
    }
    this.updateMotorWheelAdapters(components);

    // Collect world-space obstacles for bodies, upper decks and individual pin posts.
    const wireObstacles: WireObstacleBox[] = [];
    const compBox = new THREE.Box3();
    const meshBox = new THREE.Box3();
    for (const comp of components) {
      const spec = getCatalogItem(comp.modelId);
      if (spec.kind === 'breadboard' || spec.kind === 'chassis') continue;
      const node = this.compNodes.get(comp.uid);
      if (!node) continue;
      node.group.updateMatrixWorld(true);
      if (spec.kind === 'deck') {
        const plate = node.bodyMeshes.find((mesh) => mesh.userData.isAcrylicPlate);
        if (plate) {
          meshBox.setFromObject(plate);
          const { w, d } = getCarrierDimensions(comp);
          wireObstacles.push({
            uid: `${comp.uid}:plate`,
            minX: meshBox.min.x, maxX: meshBox.max.x,
            minY: meshBox.min.y, maxY: meshBox.max.y,
            minZ: meshBox.min.z, maxZ: meshBox.max.z,
            isCarrierPlate: true,
            notches: getDeckWireNotches(w, d, comp)
          });
        }
        // Preserve the open bay between the standoffs.
        for (let i = 0; i < node.obstacleMeshes.length; i++) {
          meshBox.setFromObject(node.obstacleMeshes[i]);
          if (!meshBox.isEmpty()) {
            wireObstacles.push({
              uid: `${comp.uid}__post_${i}`,
              minX: meshBox.min.x,
              maxX: meshBox.max.x,
              minY: meshBox.min.y,
              maxY: meshBox.max.y,
              minZ: meshBox.min.z,
              maxZ: meshBox.max.z
            });
          }
        }
        continue;
      }
      if (node.wireObstacleBoxes) {
        for (const [i, bounds] of node.wireObstacleBoxes.entries()) {
          meshBox.copy(bounds).applyMatrix4(node.group.matrixWorld);
          wireObstacles.push({
            uid: `${comp.uid}:body:${i}`,
            minX: meshBox.min.x, maxX: meshBox.max.x,
            minY: meshBox.min.y, maxY: meshBox.max.y,
            minZ: meshBox.min.z, maxZ: meshBox.max.z
          });
        }
      } else if (node.obstacleMeshes.length > 0) {
        compBox.makeEmpty();
        for (const m of node.obstacleMeshes) {
          meshBox.setFromObject(m);
          if (!meshBox.isEmpty()) compBox.union(meshBox);
        }
        if (!compBox.isEmpty()) {
          wireObstacles.push({
            uid: comp.uid,
            minX: compBox.min.x,
            maxX: compBox.max.x,
            minY: compBox.min.y,
            maxY: compBox.max.y,
            minZ: compBox.min.z,
            maxZ: compBox.max.z
          });
        }
      }
      // Register each metal pin post as a thin obstacle so unrelated wires never cut across it.
      // For flat axial resistors & diodes, also register the straight horizontal wire shaft (trimmed slightly inside both tips)
      // so wires approach the solder tips cleanly from outside instead of entering mid-lead and doubling back!
      const isFlatAxialRes = (spec.kind === 'resistor' || spec.kind === 'diode') && !node.isPluggedOnBoard;
      if (isFlatAxialRes && node.pinAnchors.size >= 2) {
        const anchors = Array.from(node.pinAnchors.values());
        const a = anchors[0].worldPos;
        const b = anchors[1].worldPos;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const len = Math.hypot(dx, dz);
        if (len > 0.2) {
          const trim = 0.075 / len;
          const x1 = a.x + dx * trim;
          const z1 = a.z + dz * trim;
          const x2 = b.x - dx * trim;
          const z2 = b.z - dz * trim;
          wireObstacles.push({
            uid: `${comp.uid}:axialLead`,
            minX: Math.min(x1, x2) - 0.028,
            maxX: Math.max(x1, x2) + 0.028,
            minY: a.y - 0.028,
            maxY: a.y + 0.028,
            minZ: Math.min(z1, z2) - 0.028,
            maxZ: Math.max(z1, z2) + 0.028,
            isPin: true
          });
        }
      }
      node.pinAnchors.forEach((pa, pinId) => {
        const pinMinY = isFlatAxialRes
          ? pa.worldPos.y - 0.028
          : Math.min(node.baseY, pa.worldPos.y - 0.14);
        // Protect raised free-standing terminal lugs (battery +/-, motor tabs) against low-altitude flyovers
        const isRaisedTerminal = !node.isPluggedOnBoard && !isFlatAxialRes && pa.worldPos.y - node.baseY > 0.28;
        const pinMaxY = isFlatAxialRes
          ? pa.worldPos.y + 0.028
          : isRaisedTerminal
            ? pa.worldPos.y + 0.26
            : pa.worldPos.y;
        wireObstacles.push({
          uid: `${comp.uid}:pin:${pinId}`,
          minX: pa.worldPos.x - 0.028,
          maxX: pa.worldPos.x + 0.028,
          minY: pinMinY,
          maxY: pinMaxY,
          minZ: pa.worldPos.z - 0.028,
          maxZ: pa.worldPos.z + 0.028,
          isPin: true
        });
      });
    }

    // Non-breadboard component pins use direct solder joints (sharing one clean solder bead when multiple wires
    // meet on the same pin — zero Dupont block towers!), while breadboard holes keep male Dupont plugs.
    const pinJointCounts = new Map<string, number>();

    const wireItems: {
      w: SimWireInstance;
      pA: THREE.Vector3;
      pB: THREE.Vector3;
      fromStack: number;
      toStack: number;
      underEntryHigh: boolean;
      directSolder: boolean;
      plugA: boolean;
      plugB: boolean;
    }[] = [];

    const computeSolderY = (ep: WireEndpoint, base: THREE.Vector3, isUnder: boolean): number => {
      if (ep.type !== 'pin') return base.y;
      const node = this.compNodes.get(ep.compUid);
      const compSpec = node ? getCatalogItem(node.modelId) : null;
      // Flat axial resistor/diode off-breadboard: solder directly onto the straight horizontal lead tip!
      if ((compSpec?.kind === 'resistor' || compSpec?.kind === 'diode') && node && !node.isPluggedOnBoard) {
        return base.y;
      }
      const compBaseY = node?.baseY ?? 0;
      const localPinY = base.y - compBaseY;
      // Floor-standing leaded parts (LED/cap/switch/7805, localPinY <= 0.28): unify solder joints at baseY + 0.10
      // (matching 1/4W flat resistor axis height ~0.103 so horizontal solder wires stay dead-flat!)
      if (localPinY <= 0.28) {
        return compBaseY + (isUnder ? 0.08 : 0.10);
      }
      // Raised side terminals (batteries / motors): solder directly onto the raised post/lug
      return Math.max(0.08, base.y - (isUnder ? 0.08 : 0.05));
    };

    for (const w of wires) {
      const baseA = this.resolveEndpointWorldPos(w.from, components);
      const baseB = this.resolveEndpointWorldPos(w.to, components);
      if (!baseA || !baseB) continue;

      const isCrossLayer = Math.abs(baseA.y - baseB.y) > 0.45;
      const fromUnder = isCrossLayer && baseA.y > baseB.y && w.from.type === 'pin';
      const toUnder = isCrossLayer && baseB.y > baseA.y && w.to.type === 'pin';
      const underEntryHigh = fromUnder || toUnder;
      const directSolder = w.from.type === 'pin' && w.to.type === 'pin';

      const placeEnd = (ep: WireEndpoint, base: THREE.Vector3, isUnder: boolean) => {
        if (ep.type !== 'pin') return { pos: base.clone(), stackIndex: 0 };
        const key = `${ep.compUid}:${ep.pinId}`;
        const idx = pinJointCounts.get(key) ?? 0;
        pinJointCounts.set(key, idx + 1);
        const solderY = computeSolderY(ep, base, isUnder);
        return { pos: new THREE.Vector3(base.x, solderY, base.z), stackIndex: idx };
      };

      const rA = placeEnd(w.from, baseA, fromUnder);
      const rB = placeEnd(w.to, baseB, toUnder);
      for (const [end, endpoint, pos] of [['from', w.from, rA.pos], ['to', w.to, rB.pos]] as const) {
        if (endpoint.type !== 'hole') continue;
        const halfWidth = DUPONT_HOUSING_WIDTH * 0.5;
        const seatY = pos.y - DUPONT_WIRE_EXIT_Y;
        wireObstacles.push({
          uid: `${w.uid}:${end}:plug`,
          wireUid: w.uid,
          minX: pos.x - halfWidth,
          maxX: pos.x + halfWidth,
          minY: seatY + DUPONT_HOUSING_CENTER_Y - DUPONT_HOUSING_HEIGHT * 0.5,
          maxY: pos.y,
          minZ: pos.z - halfWidth,
          maxZ: pos.z + halfWidth
        });
      }
      wireItems.push({
        w,
        pA: rA.pos,
        pB: rB.pos,
        fromStack: rA.stackIndex,
        toStack: rB.stackIndex,
        underEntryHigh,
        directSolder,
        plugA: w.from.type === 'hole',
        plugB: w.to.type === 'hole'
      });
    }
    const layerPlanMap = assignWireLayersWithPlans(wireItems, wireObstacles);
    this.previewWireRouter = createPreviewWireRouter(wireItems.map((it) => ({
      uid: it.w.uid,
      pA: it.pA,
      pB: it.pB,
      plan: layerPlanMap.get(it)!.plan
    })), wireObstacles);

    // Precompute exact 3D route corners for every wire, then detect shared vertical take-off columns
    // on ANY non-breadboard component pin (battery +/-, resistor, switch, LED, cap, motor, etc.).
    // Whenever >= 2 wires share the same vertical column, replace the Z-fighting overlapping colored
    // risers with ONE solid tinned-silver metallic busbar post and clean per-layer solder joints!
    type PinRiserInfo = {
      colKey: string;
      compUid: string;
      pinPos: THREE.Vector3;
      basePos: THREE.Vector3;
      branchPos: THREE.Vector3;
      trimCount: number;
    };
    const detectPinRiser = (
      ep: WireEndpoint,
      corners: THREE.Vector3[],
      isFrom: boolean
    ): PinRiserInfo | null => {
      if (ep.type !== 'pin' || corners.length < 3) return null;
      const c0 = isFrom ? corners[0] : corners[corners.length - 1];
      const c1 = isFrom ? corners[1] : corners[corners.length - 2];
      const c2 = corners.length >= 4 ? (isFrom ? corners[2] : corners[corners.length - 3]) : null;

      // Case 1: direct vertical riser starting right on the pin solder joint
      if (Math.hypot(c1.x - c0.x, c1.z - c0.z) < 1e-3 && Math.abs(c1.y - c0.y) > 0.025) {
        return {
          colKey: `${ep.compUid}:${ep.pinId}@${Math.round(c0.x * 50)},${Math.round(c0.z * 50)}`,
          compUid: ep.compUid,
          pinPos: c0.clone(),
          basePos: c0.clone(),
          branchPos: c1.clone(),
          trimCount: 1
        };
      }
      // Case 2: horizontal eave-escape stub under an overhanging body (e.g. LED dome) followed by vertical riser
      if (
        c2 &&
        Math.abs(c1.y - c0.y) < 0.015 &&
        Math.hypot(c2.x - c1.x, c2.z - c1.z) < 1e-3 &&
        Math.abs(c2.y - c1.y) > 0.025
      ) {
        return {
          colKey: `${ep.compUid}:${ep.pinId}@${Math.round(c1.x * 50)},${Math.round(c1.z * 50)}`,
          compUid: ep.compUid,
          pinPos: c0.clone(),
          basePos: c1.clone(),
          branchPos: c2.clone(),
          trimCount: 2
        };
      }
      return null;
    };

    const plannedItems = wireItems.map((it) => {
      const assigned = layerPlanMap.get(it)!;
      const plan = assigned.plan;
      return {
        it,
        plan,
        fromRiser: detectPinRiser(it.w.from, plan.corners, true),
        toRiser: detectPinRiser(it.w.to, plan.corners, false)
      };
    });

    const colGroups = new Map<
      string,
      {
        compUid: string;
        pinPos: THREE.Vector3;
        basePos: THREE.Vector3;
        minY: number;
        maxY: number;
        wireUids: Set<string>;
        count: number;
      }
    >();
    const addRiserToGroup = (info: PinRiserInfo | null, wireUid: string) => {
      if (!info) return;
      let grp = colGroups.get(info.colKey);
      if (!grp) {
        grp = {
          compUid: info.compUid,
          pinPos: info.pinPos.clone(),
          basePos: info.basePos.clone(),
          minY: Math.min(info.basePos.y, info.branchPos.y),
          maxY: Math.max(info.basePos.y, info.branchPos.y),
          wireUids: new Set<string>(),
          count: 0
        };
        colGroups.set(info.colKey, grp);
      }
      grp.minY = Math.min(grp.minY, info.basePos.y, info.branchPos.y);
      grp.maxY = Math.max(grp.maxY, info.basePos.y, info.branchPos.y);
      grp.wireUids.add(wireUid);
      grp.count++;
    };
    for (const p of plannedItems) {
      addRiserToGroup(p.fromRiser, p.it.w.uid);
      addRiserToGroup(p.toRiser, p.it.w.uid);
    }

    // Build shared metallic busbar posts for every pin column with >= 2 stacked vertical wires
    const activeBusColKeys = new Set<string>();
    colGroups.forEach((grp, key) => {
      if (grp.count < 2) return;
      activeBusColKeys.add(key);

      const postGroup = new THREE.Group();
      const postMat = new THREE.MeshStandardMaterial({
        color: 0xdbeafe,
        roughness: 0.22,
        metalness: 0.9
      });
      const colH = Math.max(0.04, grp.maxY - grp.minY);
      const colR = 0.024;

      // Vertical tinned-copper busbar post
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(colR, colR, colH, 12), postMat);
      shaft.position.set(grp.basePos.x, (grp.minY + grp.maxY) * 0.5, grp.basePos.z);
      shaft.castShadow = true;
      postGroup.add(shaft);

      // Clean rounded top cap + single bottom pin solder base bead
      const topCap = new THREE.Mesh(new THREE.SphereGeometry(colR, 10, 8), postMat);
      topCap.position.set(grp.basePos.x, grp.maxY, grp.basePos.z);
      postGroup.add(topCap);

      const baseBead = new THREE.Mesh(this.assets.solderBeadGeo, postMat);
      baseBead.scale.set(0.9, 0.84, 0.9);
      baseBead.position.copy(grp.pinPos);
      postGroup.add(baseBead);

      // If this column stepped out from an overhanging body (eave escape), bridge pinPos -> basePos cleanly
      const eaveDist = grp.pinPos.distanceTo(grp.basePos);
      if (eaveDist > 0.02) {
        const bridge = new THREE.Mesh(new THREE.CylinderGeometry(colR * 0.92, colR * 0.92, eaveDist, 10), postMat);
        const dir = new THREE.Vector3().subVectors(grp.basePos, grp.pinPos).normalize();
        bridge.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
        bridge.position.copy(grp.pinPos).add(grp.basePos).multiplyScalar(0.5);
        postGroup.add(bridge);

        const elbowCap = new THREE.Mesh(new THREE.SphereGeometry(colR, 10, 8), postMat);
        elbowCap.position.copy(grp.basePos);
        postGroup.add(elbowCap);
      }

      this.wireRoot.add(postGroup);
      // Inherit previous opacity across drag/rebuild so metallic busbar posts NEVER flash opaque!
      let inheritedOp: number | undefined;
      grp.wireUids.forEach((wUid) => {
        if (inheritedOp === undefined) {
        const pw = prevWireNodes.get(wUid);
        if (pw) inheritedOp = pw.normalMat.opacity;
        }
      });
      if (inheritedOp !== undefined && inheritedOp < 0.99) {
        postMat.opacity = inheritedOp;
        postMat.transparent = true;
        postMat.depthWrite = inheritedOp >= 0.55;
      }
      this.busPosts.push({ group: postGroup, mat: postMat, compUid: grp.compUid, wireUids: grp.wireUids });
    });

    for (const p of plannedItems) {
      const { it, fromRiser, toRiser } = p;
      let corners = p.plan.corners;
      let fromPlugPos = it.pA;
      let toPlugPos = it.pB;
      let fromStack = it.fromStack;
      let toStack = it.toStack;

      const useFromBus = Boolean(fromRiser && activeBusColKeys.has(fromRiser.colKey));
      const useToBus = Boolean(toRiser && activeBusColKeys.has(toRiser.colKey));
      const startSlice = useFromBus ? fromRiser!.trimCount : 0;
      const endSlice = useToBus ? corners.length - toRiser!.trimCount : corners.length;

      if (endSlice - startSlice >= 2) {
        corners = corners.slice(startSlice, endSlice);
        if (useFromBus) {
          fromPlugPos = fromRiser!.branchPos;
          fromStack = 0; // Each branch sits at its own distinct Y height on the bus post!
        }
        if (useToBus) {
          toPlugPos = toRiser!.branchPos;
          toStack = 0;
        }
      }

      const key = JSON.stringify([it.w, corners, fromPlugPos, toPlugPos, fromStack, toStack, p.plan.filletRadius, useFromBus, useToBus]);
      const previous = prevWireNodes.get(it.w.uid);
      const previousVisual = prevWireVisuals.get(it.w.uid);
      if (previous && previousVisual?.key === key) {
        previous.spec = it.w;
        previous.clearanceConflict = Boolean(p.plan.clearanceConflict);
        this.wireRoot.add(previousVisual.group);
        this.wireNodes.set(it.w.uid, previous);
        this.wireVisuals.set(it.w.uid, previousVisual);
        this.wireHitMeshes.push(previous.hitLine);
        this.wirePlugHitMeshes.push(...previousVisual.plugHits);
        prevWireVisuals.delete(it.w.uid);
        continue;
      }

      const group = new THREE.Group();
      const plugHits: THREE.Mesh[] = [];
      const wireCurve = buildWirePlanCurve(p.plan, corners);
      const curveLen = wireCurve.getLength();
      const sampleT = curveLen > 1e-4 ? Math.min(0.45, 0.065 / curveLen) : 0;
      const fromDir =
        curveLen > 1e-4
          ? wireCurve.getPointAt(sampleT).sub(fromPlugPos).normalize()
          : new THREE.Vector3(0, 1, 0);
      const toDir =
        curveLen > 1e-4
          ? wireCurve.getPointAt(1 - sampleT).sub(toPlugPos).normalize()
          : new THREE.Vector3(0, 1, 0);
      const fromPlug = buildWirePlugNode(
        it.w.uid,
        'from',
        it.w.from,
        fromPlugPos,
        it.w.color,
        this.assets,
        group,
        plugHits,
        fromStack,
        fromDir,
        useFromBus
      );
      const toPlug = buildWirePlugNode(
        it.w.uid,
        'to',
        it.w.to,
        toPlugPos,
        it.w.color,
        this.assets,
        group,
        plugHits,
        toStack,
        toDir,
        useToBus
      );
      const node = buildWireNode(it.w, wireCurve, fromPlug, toPlug, this.assets, Boolean(p.plan.clearanceConflict));
      if (previous) {
        node.phase = previous.phase;
        const wireOpacity = previous.normalMat.opacity;
        node.normalMat.opacity = wireOpacity;
        node.normalMat.transparent = wireOpacity < 0.99;
        node.normalMat.depthWrite = wireOpacity >= 0.55;
        for (const [plug, op] of [
          [fromPlug, previous.fromPlug.housingMat.opacity],
          [toPlug, previous.toPlug.housingMat.opacity]
        ] as const) {
          for (const m of [plug.housingMat, plug.bootMat]) {
            m.opacity = op;
            m.transparent = op < 0.99;
            m.depthWrite = op >= 0.55;
          }
        }
      }
      this.wireNodes.set(it.w.uid, node);
      this.wireVisuals.set(it.w.uid, { key, group, plugHits });
      group.add(node.normalMesh, node.xrayMesh, node.hitLine);
      this.wireRoot.add(group);
      this.wireHitMeshes.push(node.hitLine);
      this.wirePlugHitMeshes.push(...plugHits);
    }
    for (const { group } of prevWireVisuals.values()) {
      disposeGroupChildren(group, this.assets.sharedSet);
    }
    if (this.previewWireRequest.active) this.previewWireRequest.dirty = true;
  }

  resolveEndpointWorldPos(ep: WireEndpoint, components: SimComponentInstance[]): THREE.Vector3 | null {
    if (ep.type === 'pin') {
      const node = this.compNodes.get(ep.compUid);
      const pin = node?.pinAnchors.get(ep.pinId);
      return pin ? pin.worldPos.clone() : null;
    }
    const board = components.find((c) => c.uid === ep.boardUid);
    if (!board) return null;
    const pos = getHoleWorldPos(board, ep.holeId);
    return pos ? new THREE.Vector3(pos.x, pos.y + DUPONT_WIRE_EXIT_Y, pos.z) : null;
  }

  /** Trigger a brief 400ms cyan LED flash animation on a 3D MCU chip after online firmware upload. */
  triggerMcuFlashPulse(uid: string): void {
    this.mcuFlashPulseUntil.set(uid, performance.now() + 420);
    this.renderDirty = true;
  }

  hasWireClearanceConflict(uid: string): boolean {
    return this.wireNodes.get(uid)?.clearanceConflict === true;
  }

  getMeasurementWireCurve(uid: string): THREE.CurvePath<THREE.Vector3> | undefined {
    return this.wireNodes.get(uid)?.curve;
  }

  private getEndpointAnchor(ep: WireEndpoint, components: ReadonlyMap<string, SimComponentInstance>): THREE.Vector3 | null {
    if (ep.type === 'pin') return this.compNodes.get(ep.compUid)?.pinAnchors.get(ep.pinId)?.worldPos ?? null;
    const board = components.get(ep.boardUid);
    const hole = board && getHoleWorldPos(board, ep.holeId);
    return hole ? new THREE.Vector3(hole.x, hole.y + DUPONT_WIRE_EXIT_Y, hole.z) : null;
  }

  private quantizeHoleXYZ(wx: number, wy: number, wz: number): number {
    // Pack quantized 3D grid coordinates into a safe 53-bit integer (zero per-frame string allocation!)
    const qx = Math.round(wx * 10) + 2048;
    const qy = Math.round(wy * 5) + 256;
    const qz = Math.round(wz * 10) + 2048;
    return qx * 4194304 + qy * 4096 + qz;
  }

  private hasHighlightAt(wx: number, wy: number, wz: number): boolean {
    if (this.activeHighlightKeySet.size === 0 && this.activeTraceKeySet.size === 0) return false;
    const key = this.quantizeHoleXYZ(wx, wy, wz);
    return this.activeHighlightKeySet.has(key) || this.activeTraceKeySet.has(key);
  }

  /**
   * Render glowing breadboard internal copper strips for Observation-mode connectivity tracing.
   * Connects only the active participating holes along each bus strip (so 25-hole power rails stay clean!),
   * with depthTest=true so component pins and Dupont plugs emerge cleanly from the glowing rings.
   */
  setTraceBusHighlights(highlights: TraceBusHighlight[], components: SimComponentInstance[]) {
    const boardMap = new Map<string, SimComponentInstance>();
    for (const c of components) {
      if (getCatalogItem(c.modelId).kind === 'breadboard') boardMap.set(c.uid, c);
    }

    const sig = highlights
      .map((h) => {
        const b = boardMap.get(h.boardUid);
        const bPos = b ? `${b.x.toFixed(2)},${(b.y ?? 0).toFixed(2)},${b.z.toFixed(2)},${b.rotQuarter}` : '';
        return `${h.boardUid}:${bPos}:${h.busId}:${h.color}:${h.holeIds.join(',')}`;
      })
      .join('|');
    if (sig === this.lastTraceBusSig) return;
    this.renderDirty = true;
    this.lastTraceBusSig = sig;

    for (const batch of this.traceBusGroup.children) (batch as THREE.InstancedMesh).dispose();
    this.traceBusGroup.clear();
    this.activeTraceKeySet.clear();

    const tracesByBoard = new Map<string, BoardTrace>();
    highlights.forEach((h, stripIdx) => {
      const board = boardMap.get(h.boardUid);
      if (!board) return;

      const pts: { x: number; y: number; z: number }[] = [];
      for (const holeId of h.holeIds) {
        const wp = getHoleWorldPos(board, holeId);
        if (wp) pts.push(wp);
      }
      if (pts.length === 0) return;

      let trace = tracesByBoard.get(board.uid);
      if (!trace) {
        trace = { rings: [], segments: [] };
        tracesByBoard.set(board.uid, trace);
      }
      const yLayer = (stripIdx % 3) * 0.0006;
      for (const p of pts) {
        this.activeTraceKeySet.add(this.quantizeHoleXYZ(p.x, p.y, p.z));
        trace.rings.push({ x: p.x, y: p.y + yLayer, z: p.z, color: h.color });
      }

      if (pts.length < 2) return;
      // Each strip stays axis-aligned after the board's quarter turns.
      const axis = pts[0].x === pts[1].x ? 'z' : 'x';
      const angle = axis === 'z' ? -Math.PI / 2 : 0;
      pts.sort((a, b) => a[axis] - b[axis]);

      // The copper stops at the outer rim of each hole ring.
      const ringTrim = 0.098;
      for (let k = 1; k < pts.length; k++) {
        const a = pts[k - 1];
        const b = pts[k];
        const length = b[axis] - a[axis] - ringTrim * 2;
        if (length <= 0.005) continue;
        trace.segments.push({
          x: (a.x + b.x) * 0.5,
          y: a.y + yLayer,
          z: (a.z + b.z) * 0.5,
          length,
          angle,
          color: h.color
        });
      }
    });

    const transform = new THREE.Object3D();
    const color = new THREE.Color();
    const addLayer = <T extends TraceRing>(
      instances: T[], geometry: THREE.BufferGeometry, material: THREE.MeshBasicMaterial,
      renderOrder: number, height: number, setup: (instance: T) => void
    ) => {
      if (instances.length === 0) return;
      const mesh = new THREE.InstancedMesh(geometry, material, instances.length);
      mesh.renderOrder = renderOrder;
      mesh.frustumCulled = false;
      instances.forEach((instance, index) => {
        transform.position.set(instance.x, instance.y + height, instance.z);
        setup(instance);
        transform.updateMatrix();
        mesh.setMatrixAt(index, transform.matrix);
        mesh.setColorAt(index, color.setHex(instance.color));
      });
      this.traceBusGroup.add(mesh);
    };

    // Keep the glow, core, and rings in their original depth order. Batch separately per board for transparency sorting.
    for (const trace of tracesByBoard.values()) {
      addLayer(trace.rings, this.traceRingGeo, this.traceRingMat, 21, 0.022, () => {
        transform.scale.set(1, 1, 1);
        transform.rotation.y = 0;
      });
      addLayer(trace.segments, this.traceSegmentGeo, this.traceGlowMat, 19, 0.018, (segment) => {
        transform.scale.set(segment.length + 0.016, 1, 0.13);
        transform.rotation.y = segment.angle;
      });
      addLayer(trace.segments, this.traceSegmentGeo, this.traceCoreMat, 20, 0.020, (segment) => {
        transform.scale.set(segment.length + 0.008, 1, 0.058);
        transform.rotation.y = segment.angle;
      });
    }
  }

  /**
   * Unified breadboard highlight language across BOTH components and Dupont plugs:
   * - Exact aiming/landing hole & FREE -> ORANGE ring
   * - Exact aiming/landing hole & OCCUPIED -> RED ring (prominent)
   * - Same connected copper strip & FREE -> GREEN ring
   * - Same connected copper strip & OCCUPIED (cannot insert!) -> RED ring
   */
  showBreadboardBusHighlights(
    targets: { board: SimComponentInstance; holeId: string }[],
    occupiedKeys?: Set<string>
  ) {
    if (targets.length === 0 && this.activeHighlightKeySet.size === 0) return;
    this.renderDirty = true;
    this.busHighlightInst.count = 0;
    this.busHighlightInst.visible = false;
    this.pinHoleHighlightInst.count = 0;
    this.pinHoleHighlightInst.visible = false;
    this.blockedHoleHighlightInst.count = 0;
    this.blockedHoleHighlightInst.visible = false;
    this.activeHighlightKeySet.clear();
    if (targets.length === 0) return;

    const exactKeys = new Set(targets.map((t) => `${t.board.uid}:${t.holeId}`));
    let freeStripCursor = 0;
    let validTargetCursor = 0;
    let blockedCursor = 0;
    const seen = new Set<string>();
    const dummy = this.instDummy;

    for (const t of targets) {
      const boardTopY = (t.board.y ?? 0) + BREADBOARD_TOP_Y;
      const holes = getBusHolesForHole(t.holeId, t.board.modelId);
      for (const h of holes) {
        const key = `${t.board.uid}:${h.holeId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const [rx, rz] = rotateGridOffset(h.gx, h.gz, t.board.rotQuarter);
        const wx = t.board.x + rx * PITCH;
        const wz = t.board.z + rz * PITCH;
        const isExact = exactKeys.has(key);
        const isOccupied = occupiedKeys ? occupiedKeys.has(key) : false;
        this.activeHighlightKeySet.add(this.quantizeHoleXYZ(wx, boardTopY, wz));

        if (isOccupied) {
          if (blockedCursor < this.blockedHoleHighlightCap) {
            dummy.position.set(wx, boardTopY + (isExact ? 0.019 : 0.017), wz);
            dummy.scale.setScalar(isExact ? 1.2 : 1.0);
            dummy.updateMatrix();
            this.blockedHoleHighlightInst.setMatrixAt(blockedCursor++, dummy.matrix);
          }
        } else if (isExact) {
          if (validTargetCursor < this.pinHoleHighlightCap) {
            dummy.position.set(wx, boardTopY + 0.018, wz);
            dummy.scale.setScalar(1.14);
            dummy.updateMatrix();
            this.pinHoleHighlightInst.setMatrixAt(validTargetCursor++, dummy.matrix);
          }
        } else if (freeStripCursor < this.busHighlightCap) {
          dummy.position.set(wx, boardTopY + 0.016, wz);
          dummy.scale.setScalar(1.0);
          dummy.updateMatrix();
          this.busHighlightInst.setMatrixAt(freeStripCursor++, dummy.matrix);
        }
      }
    }

    if (freeStripCursor > 0) {
      this.busHighlightInst.count = freeStripCursor;
      this.busHighlightInst.visible = true;
      this.busHighlightInst.instanceMatrix.needsUpdate = true;
    }
    if (validTargetCursor > 0) {
      this.pinHoleHighlightInst.count = validTargetCursor;
      this.pinHoleHighlightInst.visible = true;
      this.pinHoleHighlightInst.instanceMatrix.needsUpdate = true;
    }
    if (blockedCursor > 0) {
      this.blockedHoleHighlightInst.count = blockedCursor;
      this.blockedHoleHighlightInst.visible = true;
      this.blockedHoleHighlightInst.instanceMatrix.needsUpdate = true;
    }
  }

  setWireTargetReticle(
    worldPos: THREE.Vector3 | null,
    state: 'start' | 'end' | 'blocked' = 'start',
    isBoardHole = false
  ) {
    // Breadboard holes already show the flush circular green/red hole ring — hide reticle to avoid clutter!
    if (!worldPos || isBoardHole) {
      if (this.wireTargetReticle.visible) this.renderDirty = true;
      this.wireTargetReticle.visible = false;
      return;
    }
    this.renderDirty = true;
    this.wireTargetReticle.visible = true;
    this.wireTargetReticle.position.set(worldPos.x, worldPos.y, worldPos.z);
    this.wireTargetReticle.scale.setScalar(0.95);
    const mat = this.wireTargetReticle.material as THREE.MeshBasicMaterial;
    mat.color.setHex(state === 'blocked' ? 0xf43f5e : 0xf97316);
  }

  setPreviewWire(
    startPos: THREE.Vector3 | null,
    endPos: THREE.Vector3 | null,
    color = 0x38bdf8,
    movingPlugKind: MovingPreviewPlugKind = 'none',
    startPlugKind: PreviewPlugKind = 'none',
    ignoreWireUid: string | null = null,
    isBlocked = false,
    fixedIsPin = false
  ) {
    const request = this.previewWireRequest;
    if (!startPos || !endPos) {
      request.dirty = request.active || request.dirty;
      request.active = false;
      return;
    }
    if (request.active && request.start.equals(startPos) && request.end.equals(endPos) && request.color === color &&
        request.movingPlugKind === movingPlugKind && request.startPlugKind === startPlugKind &&
        request.ignoreWireUid === ignoreWireUid && request.isBlocked === isBlocked && request.fixedIsPin === fixedIsPin) return;
    Object.assign(request, { dirty: true, active: true, color, movingPlugKind, startPlugKind, ignoreWireUid, isBlocked, fixedIsPin });
    request.start.copy(startPos);
    request.end.copy(endPos);
  }

  private updatePreviewWire() {
    const request = this.previewWireRequest;
    if (!request.dirty) return;
    request.dirty = false;
    this.previewWireMesh.visible = this.previewWireXrayMesh.visible = false;
    if (!request.active) {
      this.previewPlugGroup.visible = false;
      this.previewFemalePlugGroup.visible = false;
      this.previewStartPlugGroup.visible = false;
      this.previewStartFemaleGroup.visible = false;
      return;
    }
    const { start: startPos, end: endPos, color, movingPlugKind, startPlugKind, ignoreWireUid, isBlocked, fixedIsPin } = request;

    const startIsPin = startPlugKind === 'female' || fixedIsPin;
    const endIsPin = movingPlugKind === 'female';
    const isCrossLayer = Math.abs(startPos.y - endPos.y) > 0.45;
    const startUnder = isCrossLayer && startPos.y > endPos.y && startIsPin;
    const endUnder = isCrossLayer && endPos.y > startPos.y && endIsPin;
    const isCrossUnder = startUnder || endUnder;
    const directSolder = startIsPin && endIsPin;

    const previewPinSolderY = (pos: THREE.Vector3, isUnder: boolean): number => {
      // Look up actual component baseY from compNodes so Layer 1/2/3, chassis (0.19) and upper deck (1.75) match computeSolderY exactly!
      let matchedBaseY: number | null = null;
      this.compNodes.forEach((node) => {
        if (matchedBaseY !== null) return;
        node.pinAnchors.forEach((pa) => {
          if (
            matchedBaseY === null &&
            Math.hypot(pa.worldPos.x - pos.x, pa.worldPos.z - pos.z) < 0.03 &&
            Math.abs(pa.worldPos.y - pos.y) < 0.08
          ) {
            matchedBaseY = node.baseY;
          }
        });
      });
      if (matchedBaseY !== null) {
        const localPinY = pos.y - matchedBaseY;
        if (localPinY <= 0.28) {
          if (localPinY <= 0.145) return pos.y; // Flat axial resistor lead tip height
          return matchedBaseY + (isUnder ? 0.08 : 0.1);
        }
        return Math.max(matchedBaseY + 0.08, pos.y - (isUnder ? 0.08 : 0.05));
      }
      return Math.max(0.08, pos.y - (isUnder ? 0.08 : 0.05));
    };

    const startAttach = startPos.clone();
    if (startPlugKind === 'male') {
      this.previewStartPlugGroup.visible = true;
      this.previewStartFemaleGroup.visible = false;
      const startSeatY = Math.max(BREADBOARD_TOP_Y, startPos.y - 0.02);
      this.previewStartPlugGroup.position.set(startPos.x, startSeatY, startPos.z);
      this.previewStartPlugBootMat.color.setHex(color);
      startAttach.y = startSeatY + DUPONT_WIRE_EXIT_Y;
    } else if (startPlugKind === 'female') {
      this.previewStartPlugGroup.visible = false;
      this.previewStartFemaleGroup.visible = true;
      const sy = previewPinSolderY(startPos, startUnder);
      this.previewStartFemaleGroup.position.set(startPos.x, sy, startPos.z);
      this.previewStartFemaleBootMat.color.setHex(color);
      startAttach.y = sy;
    } else {
      this.previewStartPlugGroup.visible = false;
      this.previewStartFemaleGroup.visible = false;
      if (fixedIsPin) {
        startAttach.y = previewPinSolderY(startPos, startUnder);
      }
    }

    const endAttach = endPos.clone();
    const endIsMale = movingPlugKind === 'male' || movingPlugKind === 'loose-male';
    if (endIsMale) {
      this.previewPlugGroup.visible = true;
      this.previewFemalePlugGroup.visible = false;
      const baseSeatY = Math.max(BREADBOARD_TOP_Y, endPos.y - 0.02);
      const plugBaseY = movingPlugKind === 'loose-male'
        ? endPos.y + DUPONT_PIN_INSERTION_DEPTH
        : baseSeatY + (isBlocked ? DUPONT_PIN_INSERTION_DEPTH + 0.02 : 0);
      this.previewPlugGroup.position.set(endPos.x, plugBaseY, endPos.z);
      this.previewPlugHousingMat.color.setHex(isBlocked ? 0x7f1d1d : 0x232e3f);
      this.previewPlugHousingMat.emissive.setHex(isBlocked ? 0xef4444 : 0x000000);
      this.previewPlugHousingMat.emissiveIntensity = isBlocked ? 0.35 : 0;
      this.previewPlugBootMat.color.setHex(isBlocked ? 0xf43f5e : color);
      endAttach.y = plugBaseY + DUPONT_WIRE_EXIT_Y;
    } else if (movingPlugKind === 'female') {
      this.previewPlugGroup.visible = false;
      this.previewFemalePlugGroup.visible = true;
      const fy = previewPinSolderY(endPos, endUnder);
      this.previewFemalePlugGroup.position.set(endPos.x, fy, endPos.z);
      this.previewFemaleBootMat.color.setHex(color);
      endAttach.y = fy;
    } else {
      this.previewPlugGroup.visible = false;
      this.previewFemalePlugGroup.visible = false;
    }

    // The red plug/reticle already marks a blocked target that cannot take a wire.
    if (isBlocked || startAttach.distanceTo(endAttach) < 0.05) return;

    const previewItem = {
      pA: startAttach,
      pB: endAttach,
      underEntryHigh: isCrossUnder,
      directSolder,
      plugA: startPlugKind === 'male' || (ignoreWireUid !== null && !fixedIsPin),
      plugB: endIsMale
    };
    const { plan } = this.previewWireRouter(previewItem, ignoreWireUid);
    const curve = buildWirePlanCurve(plan);

    this.previewWireGeometry.updatePath(sampleWirePath(curve), 0.028);
    this.previewWireMat.color.setHex(color);
    liftXrayColor(color, this.previewWireXrayMat.color, 0.64, this.scratchHsl);
    this.previewWireMesh.visible = this.previewWireXrayMesh.visible = true;
  }

  /**
   * Intersect `ray` with horizontal plane `Y = planeY`, always returning a point clamped onto the workbench.
   * Near-grazing or above-horizon rays march along their heading to the desk edge instead of
   * flying to infinity or snapping back to the origin.
   */
  private intersectHorizontalPlaneSafe(ray: THREE.Ray, planeY: number, out: THREE.Vector3): THREE.Vector3 {
    this.scratchPlane.constant = -planeY;
    if (!ray.intersectPlane(this.scratchPlane, out)) {
      out.set(ray.origin.x + ray.direction.x * 1e3, planeY, ray.origin.z + ray.direction.z * 1e3);
    }
    out.x = THREE.MathUtils.clamp(out.x, -WORKBENCH_HALF_W, WORKBENCH_HALF_W);
    out.z = THREE.MathUtils.clamp(out.z, -WORKBENCH_HALF_D, WORKBENCH_HALF_D);
    return out;
  }

  /** Intersect pointer ray with an arbitrary horizontal plane Y = planeY (eliminates height parallax while dragging!) */
  raycastPlaneAtY(ndc: THREE.Vector2, planeY: number): THREE.Vector3 {
    this.setWorkbenchRay(ndc);
    return this.intersectHorizontalPlaneSafe(this.raycaster.ray, planeY, new THREE.Vector3());
  }

  pickBoardUid(ndc: THREE.Vector2): string | undefined {
    this.setWorkbenchRay(ndc);
    this.boardPickHits.length = 0;
    this.raycaster.intersectObjects(this.boardHitMeshes, false, this.boardPickHits);
    return this.boardPickHits[0]?.object.userData.compUid;
  }

  private setWorkbenchRay(ndc: THREE.Vector2) {
    const camera = this.camera;
    if (!this.isBlendingTopProjection()) {
      this.raycaster.setFromCamera(ndc, camera);
      return;
    }
    // The intermediate projection has a moving center of projection. Unproject the
    // pointer at two depths so picking follows the image during the transition.
    const { ray } = this.raycaster;
    ray.origin.set(ndc.x, ndc.y, -1).unproject(camera);
    ray.direction.set(ndc.x, ndc.y, 1).unproject(camera).sub(ray.origin).normalize();
    this.raycaster.camera = camera;
  }

  private getOrBuildGhostModel(modelId: string, isOnBoard: boolean) {
    const key = `${modelId}:${isOnBoard ? 'b' : 'd'}`;
    let entry = this.ghostModelCache.get(key);
    if (!entry) {
      const spec = getCatalogItem(modelId);
      const dummyComp: SimComponentInstance = {
        uid: `__ghost_${key}`,
        modelId,
        x: 0,
        y: 0,
        z: 0,
        rotQuarter: 0,
        switchClosed: spec.kind === 'switch' ? true : spec.kind === 'button' ? false : undefined,
        customValue: spec.kind === 'potentiometer' ? 50 : undefined
      };
      const node = buildComponentNode(dummyComp, spec, 0, isOnBoard, this.assets);
      const root = node.group;
      const bodyMats: THREE.MeshStandardMaterial[] = [];
      const seenMats = new Set<THREE.Material>();
      const pinMeshSet = new Set<THREE.Object3D>(node.pinMeshes);
      node.pinAnchors.forEach((pa) => {
        pa.padFrame.visible = false;
      });
      // Strip lights & invisible hit meshes so the ghost is ultra-lightweight and clean
      const toRemove: THREE.Object3D[] = [];
      root.traverse((obj) => {
        if (obj instanceof THREE.Light) {
          toRemove.push(obj);
          return;
        }
        if (obj instanceof THREE.Mesh) {
          if (obj.material === this.assets.pinHitMat || obj.material === this.assets.plugHitMat) {
            toRemove.push(obj);
            return;
          }
          obj.castShadow = false;
          obj.receiveShadow = false;
          const isPinMesh = pinMeshSet.has(obj);
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          const clonedMats = mats.map((m) => {
            if (this.assets.sharedSet.has(m)) return m;
            if (m instanceof THREE.MeshStandardMaterial && !seenMats.has(m)) {
              seenMats.add(m);
              m.transparent = true;
              m.opacity = isPinMesh ? 0.92 : Math.min(m.opacity, 0.72);
              m.depthWrite = isPinMesh;
              bodyMats.push(m);
            }
            return m;
          });
          obj.material = Array.isArray(obj.material) ? clonedMats : clonedMats[0];
          obj.renderOrder = isPinMesh ? 20 : 18;
        }
      });
      toRemove.forEach((o) => o.parent?.remove(o));
      root.visible = false;
      this.ghostGroup.add(root);
      entry = { root, bodyMats };
      this.ghostModelCache.set(key, entry);
    }
    return { key, entry };
  }

  setPlacementGhost(
    modelId: string | null,
    x = 0,
    y = 0,
    z = 0,
    rotQuarter = 0,
    boards: SimComponentInstance[] = [],
    occupiedKeys?: Set<string>,
    ghostState: 'none' | 'lift' | 'blocked' = 'none',
    isOnBoard = false
  ) {
    if (!modelId) {
      if (this.ghostGroup.visible) this.renderDirty = true;
      this.ghostGroup.visible = false;
      if (this.activeGhostModelKey) {
        const prev = this.ghostModelCache.get(this.activeGhostModelKey);
        if (prev) prev.root.visible = false;
        this.activeGhostModelKey = null;
      }
      return;
    }
    this.renderDirty = true;
    const spec = getCatalogItem(modelId);
    const liftY = ghostState === 'none' ? 0 : 0.16;
    this.ghostGroup.visible = true;

    const { key, entry } = this.getOrBuildGhostModel(modelId, isOnBoard);
    if (this.activeGhostModelKey && this.activeGhostModelKey !== key) {
      const prev = this.ghostModelCache.get(this.activeGhostModelKey);
      if (prev) prev.root.visible = false;
    }
    this.activeGhostModelKey = key;
    entry.root.visible = true;
    entry.root.position.set(x, y + liftY, z);
    entry.root.rotation.y = -(rotQuarter * Math.PI) / 2;

    const emissiveHex = ghostState === 'blocked' ? 0xdc2626 : 0x0ea5e9;
    const emissiveInt = ghostState === 'blocked' ? 0.55 : 0.14;
    for (const m of entry.bodyMats) {
      m.emissive.setHex(emissiveHex);
      m.emissiveIntensity = emissiveInt;
    }

    const busTargets: { board: SimComponentInstance; holeId: string }[] = [];
    this.ghostPinDots.forEach((dot, idx) => {
      const p = spec.pins[idx];
      if (!p) {
        dot.visible = false;
        return;
      }
      const wp = getPinWorldXZ(x, z, rotQuarter, p.gx, p.gz);
      dot.position.set(wp.x, y + liftY + 0.02, wp.z);
      const mat = dot.material as THREE.MeshBasicMaterial;
      mat.color.setHex(
        ghostState === 'blocked'
          ? 0xf43f5e
          : p.polarity === '+'
            ? 0xef4444
            : p.polarity === '-'
              ? 0x3b82f6
              : 0x38bdf8
      );
      dot.visible = true;

      if (ghostState !== 'lift') {
        const hit = findNearestBoardHole(boards, wp.x, wp.z, HOLE_SNAP_RADIUS, y);
        if (hit) {
          const b = boards.find((bb) => bb.uid === hit.boardUid);
          if (b) busTargets.push({ board: b, holeId: hit.hole.holeId });
        }
      }
    });
    this.showBreadboardBusHighlights(ghostState === 'lift' ? [] : busTargets, occupiedKeys);
  }

  raycastWorkbench(ndc: THREE.Vector2, components: SimComponentInstance[]) {
    const raycaster = this.raycaster;
    this.setWorkbenchRay(ndc);

    const rawHandleHits =
      this.allowPlugGrab && this.wirePlugHitMeshes.length > 0
        ? raycaster.intersectObjects(this.wirePlugHitMeshes, false)
        : [];
    const handleHits = this.replugHiddenWireUid
      ? rawHandleHits.filter((h) => h.object.userData.wireUid !== this.replugHiddenWireUid)
      : rawHandleHits;
    const pinHits = raycaster.intersectObjects(this.pinHitMeshes, false);
    const rawWireHits = raycaster.intersectObjects(this.wireHitMeshes, false);
    const wireHits = this.replugHiddenWireUid
      ? rawWireHits.filter((h) => h.object.userData.wireUid !== this.replugHiddenWireUid)
      : rawWireHits;
    const compHits = raycaster.intersectObjects(this.compHitMeshes, false);
    const boardHits = raycaster.intersectObjects(this.boardHitMeshes, false);

    const groundPt = this.intersectHorizontalPlaneSafe(
      raycaster.ray,
      -this.groundPlane.constant,
      new THREE.Vector3()
    );

    let holeHit: { boardUid: string; holeId: string; worldPos: THREE.Vector3 } | null = null;
    if (boardHits.length > 0) {
      const pt = boardHits[0].point;
      const hitBoardUid = boardHits[0].object.userData.compUid as string | undefined;
      const boards = components.filter(
        (c) => getCatalogItem(c.modelId).kind === 'breadboard' && (!hitBoardUid || c.uid === hitBoardUid)
      );
      const nearest = findNearestBoardHole(boards, pt.x, pt.z, HOLE_SNAP_RADIUS);
      if (nearest) {
        holeHit = {
          boardUid: nearest.boardUid,
          holeId: nearest.hole.holeId,
          worldPos: new THREE.Vector3(nearest.x, nearest.y + 0.02, nearest.z)
        };
      }
    }

    // 3D ray-to-point magnetic snap for free desk/multi-layer component pins (ignores behind-camera pins)
    let nearestDeskPin: { compUid: string; pinId: string; worldPos: THREE.Vector3 } | null = null;
    let bestScore = 0.22;
    const rayOrigin = raycaster.ray.origin;
    const rayDir = raycaster.ray.direction;
    this.compNodes.forEach((node) => {
      if (node.isPluggedOnBoard) return;
      node.pinAnchors.forEach((pa, pinId) => {
        const dx = pa.worldPos.x - rayOrigin.x;
        const dy = pa.worldPos.y - rayOrigin.y;
        const dz = pa.worldPos.z - rayOrigin.z;
        const along = dx * rayDir.x + dy * rayDir.y + dz * rayDir.z;
        if (along <= 0) return;
        const d = raycaster.ray.distanceToPoint(pa.worldPos);
        if (d < bestScore) {
          bestScore = d;
          nearestDeskPin = { compUid: node.uid, pinId, worldPos: pa.worldPos.clone() };
        }
      });
    });

    return { handleHits, pinHits, wireHits, compHits, boardHits, holeHit, nearestDeskPin, groundPt };
  }

  private sameRenderState(previous: SceneRenderState | null, next: SceneRenderState): boolean {
    return previous !== null &&
      previous.isEditMode === next.isEditMode &&
      previous.isWireFocus === next.isWireFocus &&
      previous.isSoftTranslucent === next.isSoftTranslucent &&
      previous.draggingCompUid === next.draggingCompUid &&
      previous.draggingCompBlocked === next.draggingCompBlocked &&
      previous.selectedCompUid === next.selectedCompUid &&
      previous.selectedWireUid === next.selectedWireUid &&
      previous.measurementWireUid === next.measurementWireUid &&
      previous.hoveredCompUid === next.hoveredCompUid &&
      previous.hoveredWireUid === next.hoveredWireUid &&
      previous.hoveredPlug?.wireUid === next.hoveredPlug?.wireUid &&
      previous.hoveredPlug?.end === next.hoveredPlug?.end &&
      previous.replugging?.wireUid === next.replugging?.wireUid &&
      previous.replugging?.movingEnd === next.replugging?.movingEnd &&
      previous.allowPlugGrab === next.allowPlugGrab &&
      previous.inspectTrace === next.inspectTrace;
  }

  renderFrame(dt: number, sim: SimFrameResult, components: SimComponentInstance[], rs: SceneRenderState): boolean {
    const cameraAnimating = this.camAnim !== null || this.orbitProjection !== null;
    if (this.cameraAnimationInterrupted && this.controls.enabled) this.stopCameraAnimation();
    const animation = this.camAnim;
    if (animation && !this.cameraAnimationInterrupted) {
      animation.elapsed += dt;
      const rawT = Math.min(1, animation.elapsed / animation.duration);
      const ease = 1 - Math.pow(1 - rawT, 3);
      this.controls.target.lerpVectors(animation.startTarget, animation.endTarget, ease);
      if (animation.kind === 'top-fit') {
        this.topCamera.zoom = THREE.MathUtils.lerp(animation.startZoom, animation.endZoom, ease);
        this.topCamera.position.copy(this.controls.target).y +=
          THREE.MathUtils.lerp(animation.startDistance, animation.endDistance, ease);
        this.topCamera.updateProjectionMatrix();
        if (rawT >= 1) this.stopCameraAnimation();
      } else {
        const { startSph, endSph, dTheta, topViewOnFinish, startTopMix, startTopScale, endTarget } = animation;
        const radius = THREE.MathUtils.lerp(startSph.radius, endSph.radius, ease);
        this.scratchSpherical.set(radius, THREE.MathUtils.lerp(startSph.phi, endSph.phi, ease), startSph.theta + dTheta * ease);
        this.scratchOffset.setFromSpherical(this.scratchSpherical);
        this.camera.position.copy(this.controls.target).add(this.scratchOffset);
        if (rawT >= 1) {
          this.stopCameraAnimation();
          if (topViewOnFinish) this.enterTopView(endTarget, endSph.radius);
        } else if (topViewOnFinish || startTopMix > 0) {
          const t = THREE.MathUtils.smoothstep(rawT, 0, 1);
          const span = this.perspectiveHalfSpanPerUnit();
          const endTopScale = topViewOnFinish ? this.topZoomForDistance(endSph.radius) * endSph.radius * span : 1;
          const topScale = THREE.MathUtils.lerp(startTopScale, endTopScale, t);
          const mix = THREE.MathUtils.lerp(startTopMix, topViewOnFinish ? 1 : 0, t);
          if (mix > 0) this.blendTopProjection(radius, mix, topScale / (radius * span));
        }
      }
    }
    this.controls.update();
    if (this.orbitProjection && !this.cameraAnimationInterrupted) {
      this.orbitProjection.elapsed += dt;
      const progress = this.orbitProjection.elapsed / 0.2;
      if (progress >= 1) {
        this.stopCameraAnimation();
      } else {
        this.blendTopProjection(this.controls.getDistance(), 1 - THREE.MathUtils.smoothstep(progress, 0, 1), this.orbitProjection.zoom);
      }
    }
    if (!cameraAnimating && !this.renderDirty && !this.previewWireRequest.dirty &&
        !sim.running && sim === this.lastRenderSimulation && this.sameRenderState(this.lastRenderState, rs)) return false;
    this.renderDirty = false;
    this.lastRenderSimulation = sim;
    this.lastRenderState = rs;
    this.updatePreviewWire();
    this.probePulsePhase += dt;

    this.studioEnv.updateForCameraY(this.camera.position.y);
    this.studioEnv.updateShadowFocus(this.controls.target);
    // Hide elevated Layer 2/3 reference workplane grid in Observation mode for a clean distraction-free view!
    this.workPlaneGroup.visible = rs.isEditMode && this.activeWorkY > 0.05;
    this.studioEnv.setDeskCenterHighlighted(!this.workPlaneGroup.visible);

    const canSpawnSmoke = this.smokeSpawnAccum >= 0.09;
    this.updateSelectionIndicator(sim, rs);
    this.updateComponentsAndSmoke(dt, sim, components, rs, canSpawnSmoke);
    this.updateWiresAndPlugs(dt, sim, rs, canSpawnSmoke);
    if (canSpawnSmoke) this.smokeSpawnAccum = 0;
    if (this.probeHaloMesh.visible || this.smokePuffs.length > 0) this.renderDirty = true;

    this.renderer.render(this.scene, this.camera);
    return true;
  }

  private updateSelectionIndicator(sim: SimFrameResult, rs: SceneRenderState) {
    const selectedNode = rs.selectedCompUid ? this.compNodes.get(rs.selectedCompUid) : undefined;
    if (selectedNode && rs.isEditMode && !rs.isWireFocus) {
      const vb = this.getCompVisualBox(selectedNode);
      const pad = 0.09;
      const w = vb.w + pad;
      const h = vb.h + pad;
      const d = vb.d + pad;
      const t = 0.026;
      const armX = Math.min(0.26, w * 0.34);
      const armY = Math.min(0.18, h * 0.38);
      const armZ = Math.min(0.26, d * 0.34);

      const ctr = this.getBodyWorldCenterXZ(selectedNode);
      this.selectionGroup.visible = true;
      this.selectionGroup.position.set(ctr.x, vb.centerY, ctr.z);
      this.selectionGroup.rotation.y = selectedNode.group.rotation.y;

      for (const b of this.selectionBars) {
        const cx = b.sx * (w * 0.5);
        const cy = b.sy * (h * 0.5);
        const cz = b.sz * (d * 0.5);
        if (b.axis === 'x') {
          b.mesh.scale.set(armX, t, t);
          b.mesh.position.set(cx - b.sx * (armX * 0.5 - t * 0.5), cy, cz);
        } else if (b.axis === 'y') {
          b.mesh.scale.set(t, armY, t);
          b.mesh.position.set(cx, cy - b.sy * (armY * 0.5 - t * 0.5), cz);
        } else {
          b.mesh.scale.set(t, t, armZ);
          b.mesh.position.set(cx, cy, cz - b.sz * (armZ * 0.5 - t * 0.5));
        }
      }
      this.selectionBasePad.scale.set(w, 1, d);
      this.selectionBasePad.position.set(0, -h * 0.5 + 0.009, 0);
      this.probeHaloMesh.visible = false;
    } else if (selectedNode && !rs.isEditMode) {
      const vb = this.getCompVisualBox(selectedNode);
      const tel = sim.components[selectedNode.uid];
      const haloMat = this.probeHaloMesh.material as THREE.MeshBasicMaterial;
      haloMat.color.setHex(
        tel?.health === 'burned' ? 0xfb7185 : tel?.health === 'hot' ? 0xfbbf24 : 0x2dd4bf
      );
      haloMat.opacity = 0.78 + 0.16 * Math.sin(this.probePulsePhase * 3.2);

      const ctr = this.getBodyWorldCenterXZ(selectedNode);
      this.probeHaloMesh.visible = true;
      // Keep above breadboard hole cap top (+0.0145) and safely below copper trace strips (+0.018+)
      const haloOffsetY = selectedNode.isPluggedOnBoard ? 0.016 : 0.011;
      this.probeHaloMesh.position.set(ctr.x, selectedNode.baseY + haloOffsetY, ctr.z);
      this.probeHaloMesh.rotation.y = selectedNode.group.rotation.y;
      this.probeHaloMesh.scale.set(vb.w + 0.42, 1, vb.d + 0.42);
      this.selectionGroup.visible = false;
    } else {
      this.selectionGroup.visible = false;
      this.probeHaloMesh.visible = false;
    }
  }

  /**
   * Unified zero-flash opacity/transparent/depthWrite transition helper:
   * - Restoring solid materials to opaque (>= 0.99) snaps atomically to opaque+depthWrite=true in 1 frame
   *   so hollow/multi-part housings (battery trays, switches, wires) NEVER suffer mid-alpha Z-cull color flashes!
   * - Fading into or holding translucent states (< 0.99) lerps smoothly with proper depthWrite rules.
   */
  private applyFadeOpacity(
    mat: THREE.MeshStandardMaterial,
    targetOp: number,
    fadeLerp: number,
    alwaysTranslucent = false,
    depthWriteWhenTranslucent = false
  ) {
    const snapToOpaque = !alwaysTranslucent && targetOp >= 0.99;
    const nextOp =
      snapToOpaque || Math.abs(targetOp - mat.opacity) < 0.012
        ? targetOp
        : mat.opacity + (targetOp - mat.opacity) * fadeLerp;
    const wantTrans = alwaysTranslucent || nextOp < 0.99;
    if (mat.transparent !== wantTrans) {
      mat.transparent = wantTrans;
      mat.needsUpdate = true;
    }
    mat.opacity = nextOp;
    mat.depthWrite = wantTrans ? depthWriteWhenTranslucent : true;
    if (nextOp !== targetOp) this.renderDirty = true;
  }

  private easeVisualValue(value: number, target: number, amount: number): number {
    if (Math.abs(target - value) < 0.001 || amount >= 1) return target;
    this.renderDirty = true;
    return THREE.MathUtils.lerp(value, target, amount);
  }

  private updateComponentsAndSmoke(
    dt: number,
    sim: SimFrameResult,
    components: SimComponentInstance[],
    rs: SceneRenderState,
    canSpawnSmoke: boolean
  ) {
    this.smokeSpawnAccum += dt;

    const isDraggingAnyPart = rs.draggingCompUid !== null || this.ghostGroup.visible;
    // Keep depthTest=true permanently on all hole rings:
    // - Translucent component shells (depthWrite=false) still let rings show cleanly through them
    // - Opaque vertical pins & Dupont plugs naturally rise right OUT OF the center of each ring!
    this.busHighlightMat.depthTest = true;
    this.pinHoleHighlightMat.depthTest = true;
    this.blockedHoleHighlightMat.depthTest = true;

    if (sim.running) {
      solveDrivetrainRpm(components, sim, (uid) => this.compNodes.get(uid)?.baseY, this.coupledRpm, this.motorWheelAdapters);
    } else if (this.coupledRpm.size > 0) {
      this.coupledRpm.clear();
    }
    const coupledRpm = this.coupledRpm;
    const camera = this.camera;
    const viewportHeightPx = this.viewportHeight * this.renderer.getPixelRatio();
    let activeLightCount = 0;

    const frameNowMs = this.mcuFlashPulseUntil.size > 0 ? performance.now() : 0;
    for (const comp of components) {
      const node = this.compNodes.get(comp.uid);
      const tel = sim.components[comp.uid];
      if (!node || !tel) continue;

      // Gently lift a dragged component above the breadboard when any pin collides with an occupied hole
      const targetCompY =
        rs.draggingCompUid === comp.uid && rs.draggingCompBlocked ? node.baseY + 0.18 : node.baseY;
      node.group.position.y = this.easeVisualValue(node.group.position.y, targetCompY, dt * 22);
      node.breadboardFace?.updateSocketDetail(camera, viewportHeightPx, node.group.position, comp.rotQuarter);

      const spec = getCatalogItem(comp.modelId);
      if (node.switchActuator) {
        if (spec.kind === 'dpdt') {
          const pos = Math.round(comp.customValue ?? 0);
          const targetRot = pos < 0 ? 0.42 : pos > 0 ? -0.42 : 0;
          node.switchActuator.rotation.z = this.easeVisualValue(node.switchActuator.rotation.z, targetRot, dt * 16);
        } else if (spec.modelId === 'sw-mini') {
          const actuator = node.switchActuator;
          actuator.position.x = this.easeVisualValue(actuator.position.x, getSlideActuatorX(spec, comp.switchClosed !== false), dt * 16);
        } else {
          const closed = comp.switchClosed !== false;
          node.switchActuator.rotation.z = this.easeVisualValue(node.switchActuator.rotation.z, closed ? 0.22 : -0.22, dt * 16);
        }
      }
      if (node.buttonPlunger && node.buttonPlungerBaseY !== undefined) {
        const pressed = comp.switchClosed === true;
        const targetY = node.buttonPlungerBaseY - (pressed ? 0.055 : 0);
        node.buttonPlunger.position.y = this.easeVisualValue(node.buttonPlunger.position.y, targetY, dt * 26);
      }
      if (node.potKnobGroup) {
        const pct =
          comp.customValue !== undefined && Number.isFinite(comp.customValue)
            ? Math.max(0, Math.min(100, comp.customValue))
            : 50;
        const targetRot = (0.5 - pct / 100) * Math.PI * 1.5;
        node.potKnobGroup.rotation.y = this.easeVisualValue(node.potKnobGroup.rotation.y, targetRot, dt * 22);
      }
      if (node.buzzerWaveRings && node.buzzerWaveBaseY !== undefined) {
        const lvl = sim.running && tel.health !== 'burned' ? (tel.buzzerLevel ?? 0) : 0;
        const active = lvl > 0.05 && !this.thermalMode;
        const tWave = sim.simTime * 3.4;
        for (let i = 0; i < node.buzzerWaveRings.length; i++) {
          const ring = node.buzzerWaveRings[i];
          const mat = ring.material as THREE.MeshBasicMaterial;
          ring.visible = active;
          if (!active) continue;
          const phase = (tWave + i / node.buzzerWaveRings.length) % 1;
          ring.position.y = node.buzzerWaveBaseY + phase * 0.42;
          const s = 0.7 + phase * 1.55;
          ring.scale.set(s, 1, s);
          mat.opacity = Math.sin(phase * Math.PI) * (0.45 + lvl * 0.4);
          mat.color.setHex(this.studioEnv.theme === 'light' ? 0x0284c7 : 0x38bdf8);
        }
      }
      const isChassis = spec.kind === 'chassis' || spec.kind === 'deck';
      const trace = !rs.isEditMode ? (rs.inspectTrace ?? null) : null;
      const isTracePrimary = trace !== null && trace.primaryCompUids.has(comp.uid);
      const isTraceNeighbor = trace !== null && !isTracePrimary && trace.neighborCompUids.has(comp.uid);
      const isTraceDimmed = trace !== null && !isTracePrimary && !isTraceNeighbor;

      // Dynamic RGB color mixing for 4-pin common-cathode RGB LED (sRGB-aware, threshold synced to ledVisual!)
      let liveLedHex = node.ledBaseHex;
      if (spec.kind === 'rgb_led' && tel.rgbBrightness && tel.health !== 'burned') {
        const [br, bg, bb] = tel.rgbBrightness;
        const maxC = Math.max(br, bg, bb);
        if (maxC > 0.002) {
          this.scratchColorA.setRGB(
            Math.min(1, Math.pow(br / maxC, 0.65)),
            Math.min(1, Math.pow(bg / maxC, 0.65)),
            Math.min(1, Math.pow(bb / maxC, 0.65)),
            THREE.SRGBColorSpace
          );
          liveLedHex = this.scratchColorA.getHex();
          if (node.ledCoreMat) node.ledCoreMat.color.setHex(liveLedHex).lerp(this.scratchColorB.setHex(0xffffff), 0.14);
          if (node.ledGlowSprite) (node.ledGlowSprite.material as THREE.SpriteMaterial).color.setHex(liveLedHex);
        }
      }

      // Unified physical-to-perceptual LED optical response (identical for all LED colors):
      // - `ledFlux`: relative luminous flux (I / I_rated), linearly proportional to forward current
      // - `ledVisual`: Stevens perceptual brightness curve (flux^0.48), continuous from 0 with zero hard jump
      // Attenuate dimmed background & neighbor LEDs' halo/core during Observation trace so unrelated LEDs don't steal focus!
      const ledTraceGain = isTraceDimmed ? 0.2 : isTraceNeighbor ? 0.5 : 1.0;
      const ledFlux = tel.health === 'burned' ? 0 : Math.max(0, Math.min(1.25, tel.ledBrightness ?? 0));
      const ledVisual = ledFlux > 0.002 ? Math.pow(ledFlux, 0.48) : 0;
      if (node.ledDomeMat) {
        node.ledDomeMat.emissiveIntensity = ledVisual * 1.55 * (isTraceDimmed ? 0.35 : 1.0);
        const lightIntensity = ledFlux * 3.8 * ledTraceGain;
        if (lightIntensity > 0.005 && node.ledLightLocalPos) {
          node.group.updateWorldMatrix(true, false);
          this.scratchPos.copy(node.ledLightLocalPos).applyMatrix4(node.group.matrixWorld);
          let slotIdx = -1;
          if (activeLightCount < this.LED_LIGHT_POOL_SIZE) {
            slotIdx = activeLightCount++;
          } else {
            let minIdx = 0;
            let minInt = this.ledLightSlots[0].intensity;
            for (let i = 1; i < this.LED_LIGHT_POOL_SIZE; i++) {
              if (this.ledLightSlots[i].intensity < minInt) {
                minInt = this.ledLightSlots[i].intensity;
                minIdx = i;
              }
            }
            if (lightIntensity > minInt) slotIdx = minIdx;
          }
          if (slotIdx >= 0) {
            const slot = this.ledLightSlots[slotIdx];
            slot.x = this.scratchPos.x;
            slot.y = this.scratchPos.y;
            slot.z = this.scratchPos.z;
            slot.hex = liveLedHex ?? 0xffffff;
            slot.intensity = lightIntensity;
          }
        }
        if (node.ledCoreMesh && node.ledCoreMat) {
          node.ledCoreMesh.visible = ledVisual > 0.02 && !this.thermalMode;
          node.ledCoreMat.opacity = Math.min(0.95, ledVisual * 0.9) * ledTraceGain;
          node.ledCoreMesh.scale.setScalar(0.42 + ledVisual * 0.32);
        }
        if (node.ledGlowSprite) {
          const showGlow = ledVisual > 0.02 && !this.thermalMode;
          node.ledGlowSprite.visible = showGlow;
          if (showGlow) {
            const gMat = node.ledGlowSprite.material as THREE.SpriteMaterial;
            // Use NormalBlending on light studio desk so red/green/blue halos stay deeply saturated instead of washing white!
            const isLightStudio = this.studioEnv.theme === 'light';
            const targetBlend = isLightStudio ? THREE.NormalBlending : THREE.AdditiveBlending;
            if (gMat.blending !== targetBlend) {
              gMat.blending = targetBlend;
              gMat.needsUpdate = true;
            }
            const gain = isLightStudio ? 0.62 : 0.86;
            const cap = isLightStudio ? 0.68 : 0.92;
            gMat.opacity = Math.min(cap, ledVisual * gain) * ledTraceGain;
            const s = 0.46 + ledVisual * 0.56;
            node.ledGlowSprite.scale.set(s, s, 1);
          }
        }
      }
      if (node.motorShaft && tel.motorRpm) {
        const omega = (tel.motorRpm * Math.PI * 2) / 60;
        node.motorShaft.rotation.x += Math.sign(omega) * Math.min(36, Math.abs(omega) * VISUAL_OMEGA_SCALE) * dt;
      }
      if (node.rotorGroup) {
        const rpm = coupledRpm.get(comp.uid) ?? 0;
        if (Math.abs(rpm) > 1) {
          const omega = (rpm * Math.PI * 2) / 60;
          const step = Math.sign(omega) * Math.min(36, Math.abs(omega) * VISUAL_OMEGA_SCALE) * dt;
          if (node.rotorAxis === 'z') node.rotorGroup.rotation.z += step;
          else node.rotorGroup.rotation.x += step;
        }
      }

      const makeBodyGhost = spec.kind !== 'breadboard' && !isChassis && rs.isWireFocus;
      const makeBodyTranslucent =
        !makeBodyGhost &&
        spec.kind !== 'breadboard' &&
        !isChassis &&
        (this.xrayMode || isDraggingAnyPart || rs.isSoftTranslucent);

      const hidePinFrame = rs.isEditMode && comp.uid === rs.draggingCompUid;
      node.pinAnchors.forEach((pa) => {
        const padMat = pa.padFrame.material as THREE.MeshBasicMaterial;
        const coveredByCircle =
          node.isPluggedOnBoard && this.hasHighlightAt(pa.worldPos.x, node.baseY, pa.worldPos.z);
        pa.padFrame.visible = !hidePinFrame && !coveredByCircle && node.isPluggedOnBoard;
        padMat.opacity = node.isPluggedOnBoard ? (isTraceDimmed ? 0.16 : 0.55) : 0;
        padMat.depthTest = true;
        pa.padFrame.scale.setScalar(1);
      });

      const fadeLerp = Math.min(1, dt * 18);
      const camY = this.camera.position.y;
      const acrylicY = node.baseY + (spec.kind === 'chassis' ? CHASSIS_CLEARANCE_Y - 0.02 : spec.size.h - 0.16);
      const underside = isChassis ? 1 - THREE.MathUtils.smoothstep(camY - acrylicY, -0.55, 0.55) : 0;

      // Deduplicate materials per component so shared materials (cells, springs, lugs, posts) NEVER multi-lerp 2x-5x faster than outer housings!
      const seenMats = this.frameSeenMats;
      seenMats.clear();
      for (const m of node.bodyMeshes) {
        const isAcrylicMesh = isChassis && Boolean(m.userData.isAcrylicPlate);
        const isCarrierTrim = isChassis && Boolean(m.userData.isCarrierTrim);
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const rawMat of mats) {
          if (!(rawMat instanceof THREE.MeshStandardMaterial) || seenMats.has(rawMat)) continue;
          seenMats.add(rawMat);
          const isLedDome = rawMat === node.ledDomeMat;
          let targetOp = 1;
          if (spec.kind === 'breadboard') {
            targetOp = camY < node.baseY - 0.04 ? 0.2 : 1;
          } else if (isAcrylicMesh) {
            const fadeChassis =
              rs.isWireFocus || this.xrayMode || isDraggingAnyPart || rs.isSoftTranslucent || trace !== null;
            targetOp = THREE.MathUtils.lerp(fadeChassis ? 0.22 : 0.52, 0.14, underside);
          } else if (isCarrierTrim && underside > 0) {
            targetOp = THREE.MathUtils.lerp(1, 0.22, underside);
          } else if (trace !== null) {
            // Observation-mode 3-tier visual hierarchy:
            // Tier 1 (Primary): 100% solid (LED dome 0.88)
            // Tier 2 (1-hop neighbor): ~62% gently dimmed (keeps focus on primary while showing pin alignment)
            // Tier 3 (Unrelated background): ~20% softly ghosted
            if (this.xrayMode) {
              targetOp = isTracePrimary ? 0.42 : isTraceNeighbor ? 0.28 : 0.14;
            } else if (isTracePrimary) {
              targetOp = isLedDome ? 0.88 : 1.0;
            } else if (isTraceNeighbor) {
              targetOp = isLedDome ? 0.62 : 0.68;
            } else {
              targetOp = 0.2;
            }
          } else if (makeBodyGhost) {
            targetOp = 0.16;
          } else if (makeBodyTranslucent) {
            targetOp = 0.32;
          } else if (isLedDome) {
            targetOp = 0.88;
          }

          this.applyFadeOpacity(
            rawMat,
            targetOp,
            fadeLerp,
            isLedDome || isAcrylicMesh,
            isLedDome && targetOp >= 0.6
          );

          if (tel.health === 'burned') {
            rawMat.color.setHex(0x18181b);
            rawMat.emissive.setHex(0x000000);
            rawMat.emissiveIntensity = 0;
          } else if (this.thermalMode) {
            const tc = tempToThermalColor(tel.temperature);
            rawMat.color.copy(tc);
            rawMat.emissive.copy(tc);
            rawMat.emissiveIntensity = 0.25;
          } else {
            const isRfVtIndicator = rawMat === node.rfVtIndicatorMat;
            const isMcuStatusLed = rawMat === node.mcuStatusLedMat;
            if (isLedDome && liveLedHex !== undefined && node.ledOffHex !== undefined) {
              this.scratchColorA.setHex(node.ledOffHex);
              this.scratchColorB.setHex(liveLedHex);
              rawMat.color.copy(this.scratchColorA).lerp(this.scratchColorB, Math.min(1, ledVisual));
            } else if (isRfVtIndicator) {
              const mask = Math.round(comp.customValue ?? 0) & 0x0f;
              const powered = sim.running && tel.voltage >= 2.8 && tel.voltage <= 6.3;
              const on = powered && mask !== 0;
              rawMat.color.setHex(on ? 0x38bdf8 : powered ? 0x1e3a5f : 0x1e293b);
              rawMat.emissive.setHex(on ? 0x38bdf8 : 0x000000);
              rawMat.emissiveIntensity = on ? 1.6 : 0;
              continue;
            } else if (isMcuStatusLed) {
              const flashUntil = this.mcuFlashPulseUntil.get(comp.uid) ?? 0;
              if (flashUntil > 0 && frameNowMs < flashUntil) {
                const blink = (Math.floor(frameNowMs / 55) & 1) === 0;
                rawMat.color.setHex(blink ? 0x38bdf8 : 0x0ea5e9);
                rawMat.emissive.setHex(0x38bdf8);
                rawMat.emissiveIntensity = blink ? 2.2 : 0.7;
                this.renderDirty = true;
              } else {
                if (flashUntil > 0) this.mcuFlashPulseUntil.delete(comp.uid);
                const mcu = tel.mcu;
                if (!sim.running || !mcu || mcu.powerState === 'off' || mcu.powerState === 'burned') {
                  rawMat.color.setHex(0x1e293b);
                  rawMat.emissive.setHex(0x000000);
                  rawMat.emissiveIntensity = 0;
                } else if (mcu.runtimeError) {
                  rawMat.color.setHex(0xef4444);
                  rawMat.emissive.setHex(0xef4444);
                  rawMat.emissiveIntensity = 1.6;
                } else if (mcu.powerState === 'brownout' || mcu.powerState === 'reset_pin') {
                  rawMat.color.setHex(0xf59e0b);
                  rawMat.emissive.setHex(0xf59e0b);
                  rawMat.emissiveIntensity = 1.4;
                } else {
                  rawMat.color.setHex(0x22c55e);
                  rawMat.emissive.setHex(0x22c55e);
                  rawMat.emissiveIntensity = 1.3;
                }
              }
              continue;
            } else {
              const orig = node.originalColors.get(m === node.breadboardFace ? node.breadboardFace.baseMaterial : rawMat);
              if (orig !== undefined) rawMat.color.setHex(orig);
            }
            if (tel.health === 'hot') {
              rawMat.emissive.setHex(0x991b1b);
              rawMat.emissiveIntensity = Math.min(0.85, (tel.temperature - 70) / 80);
            } else if (isLedDome && liveLedHex !== undefined) {
              // Restore LED emissive color after exiting thermalMode or cooling down / repairing!
              rawMat.emissive.setHex(liveLedHex);
            } else if (typeof m.userData.rfChannel === 'number') {
              const pressed = (Math.round(comp.customValue ?? 0) & (1 << m.userData.rfChannel)) !== 0;
              rawMat.emissive.copy(rawMat.color);
              rawMat.emissiveIntensity = pressed ? 0.85 : 0;
            } else {
              rawMat.emissive.setHex(0x000000);
              rawMat.emissiveIntensity = 0;
            }
          }
        }
      }

      const smoking = tel.temperature > 95 || (tel.health === 'burned' && tel.temperature > 35);
      if (smoking) this.renderDirty = true;
      if (canSpawnSmoke && smoking && this.smokePuffs.length < this.SMOKE_POOL_CAP) {
        const ctr = this.getBodyWorldCenterXZ(node);
        this.smokePuffs.push({
          x: ctr.x + (Math.random() - 0.5) * 0.26,
          y: node.baseY + Math.max(0.5, spec.size.h * 0.8),
          z: ctr.z + (Math.random() - 0.5) * 0.26,
          velY: 0.55 + Math.random() * 0.35,
          life: 0,
          maxLife: 1.4,
          burned: tel.health === 'burned'
        });
      }
    }

    // Flush pooled PointLights (constant NUM_POINT_LIGHTS across the whole session)
    for (let i = 0; i < this.LED_LIGHT_POOL_SIZE; i++) {
      const pt = this.ledLightPool[i];
      if (i < activeLightCount) {
        const slot = this.ledLightSlots[i];
        pt.position.set(slot.x, slot.y, slot.z);
        pt.color.setHex(slot.hex);
        pt.intensity = slot.intensity;
      } else {
        pt.intensity = 0;
      }
    }

    // Update & pack pooled smoke puffs into a single InstancedMesh draw call
    this.instQuat.identity();
    for (let i = this.smokePuffs.length - 1; i >= 0; i--) {
      const p = this.smokePuffs[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.smokePuffs.splice(i, 1);
        continue;
      }
      p.y += p.velY * dt;
    }
    const smokeCount = Math.min(this.SMOKE_POOL_CAP, this.smokePuffs.length);
    for (let i = 0; i < smokeCount; i++) {
      const p = this.smokePuffs[i];
      const t = p.life / p.maxLife;
      // Grow quickly then fade down cleanly before despawn so puffs vanish without popping
      const s = t < 0.72 ? 1 + t * 2.2 : Math.max(0.05, (1 + 0.72 * 2.2) * ((1 - t) / 0.28));
      this.scratchPos.set(p.x, p.y, p.z);
      this.instScale.setScalar(s);
      this.instMatrix.compose(this.scratchPos, this.instQuat, this.instScale);
      this.smokeInstMesh.setMatrixAt(i, this.instMatrix);
      this.smokeInstMesh.setColorAt(i, this.instColor.setHex(p.burned ? 0x64748b : 0xe2e8f0));
    }
    this.smokeInstMesh.count = smokeCount;
    if (smokeCount > 0) {
      this.smokeInstMesh.instanceMatrix.needsUpdate = true;
      if (this.smokeInstMesh.instanceColor) this.smokeInstMesh.instanceColor.needsUpdate = true;
    }
  }

  private updateWiresAndPlugs(
    dt: number,
    sim: SimFrameResult,
    rs: SceneRenderState,
    canSpawnSmoke: boolean
  ) {
    const up = this.scratchUp;
    const posTmp = this.scratchPos;
    const tanTmp = this.scratchTan;
    const focusWire = rs.selectedWireUid;
    const trace = !rs.isEditMode ? (rs.inspectTrace ?? null) : null;
    const replugUid = rs.replugging?.wireUid ?? null;
    const replugEnd = rs.replugging?.movingEnd ?? null;
    const isDraggingAnyPart = rs.draggingCompUid !== null || this.ghostGroup.visible;

    this.allowPlugGrab = rs.allowPlugGrab;
    this.replugHiddenWireUid = replugUid;

    const fadeLerp = Math.min(1, dt * 18);
    const applyPlugStyle = (
      plug: WirePlug3D,
      wireColor: number,
      targetPlugOpacity: number,
      isHoveredGrab: boolean,
      wireHealth: 'ok' | 'hot' | 'burned',
      wireTemp: number
    ) => {
      for (const m of [plug.housingMat, plug.bootMat]) {
        this.applyFadeOpacity(m, targetPlugOpacity, fadeLerp);
      }

      if (wireHealth === 'burned') {
        plug.housingMat.color.setHex(0x18181b);
        plug.bootMat.color.setHex(0x18181b);
      } else if (this.thermalMode) {
        const tc = tempToThermalColor(wireTemp);
        plug.housingMat.color.copy(tc);
        plug.bootMat.color.copy(tc);
      } else {
        plug.housingMat.color.setHex(plug.kind === 'solder' ? 0xdbeafe : 0x232e3f);
        plug.bootMat.color.setHex(wireColor);
      }

      if (isHoveredGrab) {
        plug.housingMat.emissive.setHex(0x38bdf8);
        plug.housingMat.emissiveIntensity = 0.48;
        plug.bootMat.emissive.setHex(0xfacc15);
        plug.bootMat.emissiveIntensity = 0.5;
      } else if (this.thermalMode && wireHealth !== 'burned') {
        const tc = tempToThermalColor(wireTemp);
        plug.housingMat.emissive.copy(tc);
        plug.housingMat.emissiveIntensity = 0.25;
        plug.bootMat.emissive.copy(tc);
        plug.bootMat.emissiveIntensity = 0.25;
      } else {
        plug.housingMat.emissive.setHex(0x000000);
        plug.housingMat.emissiveIntensity = 0;
        plug.bootMat.emissive.setHex(0x000000);
        plug.bootMat.emissiveIntensity = 0;
      }
      if (plug.kind === 'solder') {
        const targetScale = isHoveredGrab ? 1.35 : 1.0;
        plug.hoverScale = this.easeVisualValue(plug.hoverScale, targetScale, dt * 18);
        plug.group.scale.setScalar(plug.hoverScale);
        plug.group.position.copy(plug.basePos);
      }
    };

    let arrowCount = 0;
    this.instScale.set(1, 1, 1);
    this.wireNodes.forEach((wn) => {
      if (this.placementWirePreview?.affected.has(wn.uid)) {
        wn.fromPlug.group.visible = wn.toPlug.group.visible = false;
        wn.normalMesh.visible = wn.xrayMesh.visible = false;
        return;
      }
      const isBeingReplugged = replugUid === wn.uid;
      const isTraceWire = trace !== null && trace.highlightedWireUids.has(wn.uid);
      const isSecondaryNetWire = isTraceWire && focusWire !== null && focusWire !== wn.uid;
      const isPrimarySelectedWire = isTraceWire && focusWire !== null && focusWire === wn.uid;
      const isMeasuredWire = rs.measurementWireUid === wn.uid;
      const isFocused = trace !== null ? isTraceWire : focusWire === wn.uid;
      const wt = sim.wires[wn.uid];
      const wireTemp = wt?.temperature ?? 25;
      const wireHealth = wt?.health ?? 'ok';

      for (const [end, plug] of [
        ['from', wn.fromPlug],
        ['to', wn.toPlug]
      ] as const) {
        const hidePulledPlug = isBeingReplugged && replugEnd === end;
        plug.group.visible = !hidePulledPlug;
        if (plug.ring) {
          const coveredByCircle = this.hasHighlightAt(plug.basePos.x, plug.basePos.y, plug.basePos.z);
          plug.ring.visible = !hidePulledPlug && !coveredByCircle;
        }

        if (!hidePulledPlug) {
          const plugOpacity = isMeasuredWire ? 1 : trace !== null
            ? isSecondaryNetWire
              ? 0.72
              : isTraceWire
                ? 1.0
                : 0.18
            : isFocused
              ? 1.0
              : focusWire
                ? rs.isWireFocus
                  ? 0.16
                  : 0.24
                : rs.isWireFocus
                  ? 0.22
                  : isDraggingAnyPart
                    ? 0.25
                    : this.xrayMode
                      ? 0.35
                      : 1.0;
          const isHoveredGrab =
            rs.allowPlugGrab &&
            rs.hoveredPlug !== null &&
            rs.hoveredPlug.wireUid === wn.uid &&
            rs.hoveredPlug.end === end;
          applyPlugStyle(plug, wn.spec.color, plugOpacity, isHoveredGrab, wireHealth, wireTemp);
        }
      }

      if (isBeingReplugged) {
        wn.normalMesh.visible = false;
        wn.xrayMesh.visible = false;
        return;
      }

      wn.normalMesh.visible = true;
      // Depth-fail X-Ray silhouette pass: ONLY enabled for wires the user is actively focusing, hovering, or tracing
      // (0 extra draw calls when idle & 0 in Play mode!)
      const isHoveredWire =
        rs.hoveredWireUid === wn.uid ||
        (rs.hoveredPlug !== null && rs.hoveredPlug.wireUid === wn.uid);
      const showXraySilhouette = isMeasuredWire || isTraceWire || focusWire === wn.uid || isHoveredWire;
      wn.xrayMesh.visible = showXraySilhouette;
      if (showXraySilhouette) {
        if (wireHealth === 'burned') {
          wn.xrayMat.color.setHex(0x64748b);
        } else if (this.thermalMode) {
          wn.xrayMat.color.copy(tempToThermalColor(wireTemp));
        } else {
          liftXrayColor(wn.spec.color, wn.xrayMat.color, 0.62, this.scratchHsl);
        }
        wn.xrayMat.opacity = isSecondaryNetWire ? 0.28 : 0.46;
      }
      // Unify fading: dim non-focused wires consistently during Observation trace, wire-focus, X-Ray, AND dragging!
      // In full-net wire trace, keep the clicked measured wire 100% solid & gently boosted while sibling net wires sit at 72%.
      const targetOpacity = isMeasuredWire ? 1 : trace !== null
        ? isSecondaryNetWire
          ? 0.72
          : isTraceWire
            ? 1.0
            : 0.18
        : isFocused
          ? 1.0
          : focusWire
            ? 0.24
            : isDraggingAnyPart
              ? 0.42
              : rs.isWireFocus || this.xrayMode
                ? 0.55
                : 1.0;
      this.applyFadeOpacity(wn.normalMat, targetOpacity, fadeLerp);

      // Wire thermal coloring, hot glow & burned charred appearance
      if (wireHealth === 'burned') {
        wn.normalMat.color.setHex(0x18181b);
        wn.normalMat.emissive.setHex(0x000000);
        wn.normalMat.emissiveIntensity = 0;
      } else if (this.thermalMode) {
        const tc = tempToThermalColor(wireTemp);
        wn.normalMat.color.copy(tc);
        wn.normalMat.emissive.copy(tc);
        wn.normalMat.emissiveIntensity = 0.28;
      } else {
        wn.normalMat.color.setHex(wn.spec.color);
        if (wireHealth === 'hot') {
          wn.normalMat.emissive.setHex(0x991b1b);
          wn.normalMat.emissiveIntensity = Math.min(0.85, (wireTemp - 70) / 80);
        } else if (isMeasuredWire || isPrimarySelectedWire) {
          // Subtle self-luminous boost so the measured wire stands out cleanly from sibling net wires (even dark GND!)
          wn.normalMat.emissive.setHex(0x38bdf8);
          wn.normalMat.emissiveIntensity = 0.22;
        } else {
          wn.normalMat.emissive.setHex(0x000000);
          wn.normalMat.emissiveIntensity = 0;
        }
      }

      // Spawn rising smoke puffs from wire midpoint if overheating or melted!
      const smoking = wireTemp > 95 || (wireHealth === 'burned' && wireTemp > 35);
      if (smoking) this.renderDirty = true;
      if (canSpawnSmoke && smoking && this.smokePuffs.length < this.SMOKE_POOL_CAP) {
        this.sampleWirePolyline(wn, 0.5, posTmp, tanTmp);
        this.smokePuffs.push({
          x: posTmp.x + (Math.random() - 0.5) * 0.16,
          y: posTmp.y + 0.08,
          z: posTmp.z + (Math.random() - 0.5) * 0.16,
          velY: 0.55 + Math.random() * 0.35,
          life: 0,
          maxLife: 1.4,
          burned: wireHealth === 'burned'
        });
      }

      const amps = wt ? wt.current : 0;
      const absI = Math.abs(amps);
      if (!sim.running || absI < 0.0008 || wireHealth === 'burned' || (trace !== null && !isTraceWire)) {
        return;
      }

      const dir = amps >= 0 ? 1 : -1;
      const worldSpeed = 0.42 + Math.min(1.1, Math.log10(1 + absI * 40) * 0.55);
      wn.phase = (wn.phase + (dir * worldSpeed * dt) / wn.curveLength) % 1;
      if (wn.phase < 0) wn.phase += 1;

      const n = wn.particleCount;
      for (let i = 0; i < n && arrowCount < this.ARROW_POOL_CAP; i++) {
        const u = (wn.phase + i / n) % 1;
        this.sampleWirePolyline(wn, u, posTmp, tanTmp);
        if (dir === -1) tanTmp.negate();
        if (tanTmp.lengthSq() < 1e-10) tanTmp.set(0, 1, 0);
        else tanTmp.normalize();
        this.instQuat.setFromUnitVectors(up, tanTmp);
        this.instMatrix.compose(posTmp, this.instQuat, this.instScale);
        this.arrowInstMesh.setMatrixAt(arrowCount++, this.instMatrix);
      }
    });
    this.arrowInstMesh.count = arrowCount;
    if (arrowCount > 0) this.arrowInstMesh.instanceMatrix.needsUpdate = true;

    // Keep shared metallic busbar posts visually synced with Observation trace, wire focus, X-Ray, thermal & burned modes!
    for (const bp of this.busPosts) {
      let hasHighlightedWire = false;
      let maxTemp = 25;
      let anyHot = false;
      let allBurned = bp.wireUids.size > 0;
      let visibleWireCount = 0;
      bp.wireUids.forEach((wUid) => {
        if (wUid !== replugUid && !this.placementWirePreview?.affected.has(wUid)) visibleWireCount++;
        if (trace !== null ? trace.highlightedWireUids.has(wUid) : focusWire === wUid) {
          hasHighlightedWire = true;
        }
        const wt = sim.wires[wUid];
        if (wt) {
          if (wt.temperature > maxTemp) maxTemp = wt.temperature;
          if (wt.health === 'hot') anyHot = true;
          if (wt.health !== 'burned') allBurned = false;
        } else {
          allBurned = false;
        }
      });
      bp.group.visible = visibleWireCount > 0;
      if (!bp.group.visible) continue;

      const targetOp =
        trace !== null
          ? hasHighlightedWire || trace.primaryCompUids.has(bp.compUid)
            ? 1.0
            : 0.18
          : focusWire
            ? hasHighlightedWire
              ? 1.0
              : 0.24
            : isDraggingAnyPart
              ? 0.35
              : rs.isWireFocus || this.xrayMode
                ? 0.42
                : 1.0;

      this.applyFadeOpacity(bp.mat, targetOp, fadeLerp);

      if (allBurned) {
        bp.mat.color.setHex(0x18181b);
        bp.mat.emissive.setHex(0x000000);
        bp.mat.emissiveIntensity = 0;
      } else if (this.thermalMode) {
        const tc = tempToThermalColor(maxTemp);
        bp.mat.color.copy(tc);
        bp.mat.emissive.copy(tc);
        bp.mat.emissiveIntensity = 0.25;
      } else {
        bp.mat.color.setHex(0xdbeafe);
        if (anyHot) {
          bp.mat.emissive.setHex(0x991b1b);
          bp.mat.emissiveIntensity = Math.min(0.65, (maxTemp - 70) / 90);
        } else {
          bp.mat.emissive.setHex(0x000000);
          bp.mat.emissiveIntensity = 0;
        }
      }
    }
  }

  /** Zero-allocation position + tangent sampling from a wire's precomputed cumulative-length polyline */
  private sampleWirePolyline(wn: Wire3DNode, u: number, outPos: THREE.Vector3, outTan: THREE.Vector3) {
    const pts = wn.arcPts;
    const cum = wn.arcCumLen;
    const lastIdx = pts.length - 1;
    if (lastIdx < 1) {
      if (pts.length === 1) outPos.copy(pts[0]);
      else outPos.set(0, 0, 0);
      outTan.set(0, 1, 0);
      return;
    }
    const total = cum[lastIdx];
    const target = Math.max(0, Math.min(total, u * total));
    let lo = 0;
    let hi = lastIdx - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid + 1] < target) lo = mid + 1;
      else hi = mid;
    }
    const segLen = cum[lo + 1] - cum[lo];
    const alpha = segLen > 1e-6 ? (target - cum[lo]) / segLen : 0;
    outPos.lerpVectors(pts[lo], pts[lo + 1], alpha);
    outTan.subVectors(pts[lo + 1], pts[lo]);
  }

  /** Release all GPU geometries, materials, textures, controls, and event listeners on unmount/HMR */
  dispose() {
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.onWebGLContextRestored);
    this.perspectiveControls.dispose();
    this.topControls.dispose();
    disposeGroupChildren(this.compRoot, this.assets.sharedSet);
    disposeGroupChildren(this.wireRoot, this.assets.sharedSet);
    disposeGroupChildren(this.ghostGroup, this.assets.sharedSet);
    this.ghostModelCache.clear();
    for (const batch of this.traceBusGroup.children) (batch as THREE.InstancedMesh).dispose();
    this.traceBusGroup.clear();
    this.traceRingGeo.dispose();
    this.traceSegmentGeo.dispose();
    this.traceRingMat.dispose();
    this.traceGlowMat.dispose();
    this.traceCoreMat.dispose();
    this.smokeInstMesh.dispose();
    this.smokeGeo.dispose();
    this.smokeMat.dispose();
    this.arrowInstMesh.dispose();
    this.arrowInstMat.dispose();
    this.previewWireGeometry.dispose();
    this.previewWireMat.dispose();
    this.previewWireXrayMat.dispose();
    this.workPlaneGridL2.dispose();
    this.workPlaneGridL3.dispose();
    this.workPlaneSheetMat.dispose();
    for (const item of this.assets.sharedSet) item.dispose();
    this.assets.geoCache.forEach((g) => g.dispose());
    this.assets.texCache.forEach((t) => t.dispose());
    this.assets.geoCache.clear();
    this.assets.texCache.clear();
    this.studioEnv.dispose();
    this.renderer.dispose();
  }
}
