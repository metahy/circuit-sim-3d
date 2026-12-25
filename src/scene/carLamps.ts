import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { isLampOn, type LampChannel, type LampControls } from '../circuit/circuitData';

type Outline = [number, number][];

const frontOutline: Outline = [
  [-0.43, 0.085], [-0.32, 0.158], [0.25, 0.162], [0.42, 0.13],
  [0.37, -0.064], [0.20, -0.128], [-0.35, -0.125], [-0.43, -0.06]
];
const rearOutline: Outline = [
  [-0.29, 0.102], [-0.23, 0.144], [0.23, 0.144], [0.31, 0.095],
  [0.27, -0.087], [0.18, -0.128], [-0.24, -0.125], [-0.30, -0.064]
];

// Build the face in the YZ plane with the optics pointing along +X.
function face(outline: Outline, x: number, depth: number, bevel: number, scale = 1) {
  const shape = new THREE.Shape(outline.map(([u, y]) => new THREE.Vector2(-u * scale, y * scale)));
  return new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 1, steps: 1
  }).rotateY(Math.PI / 2).translate(x, 0, 0);
}

function combine(parts: THREE.BufferGeometry[]) {
  // The projector rings and extruded faces use different index layouts.
  const buffers = parts.map((part) => part.index ? part.toNonIndexed() : part);
  const geometry = mergeGeometries(buffers)!;
  for (const part of new Set([...parts, ...buffers])) part.dispose();
  return geometry;
}

function createOpticalGeometry() {
  const reflectors: THREE.BufferGeometry[] = [];
  const head: THREE.BufferGeometry[] = [];
  head.push(face([[-0.36, 0.074], [0.23, 0.074], [0.364, 0.114], [0.32, 0.132], [0.22, 0.108], [-0.33, 0.108]], 0.193, 0.016, 0.004));
  for (const z of [-0.257, -0.077]) {
    reflectors.push(new THREE.TorusGeometry(0.071, 0.012, 6, 18).rotateY(Math.PI / 2).translate(0.201, -0.019, z));
    head.push(new THREE.SphereGeometry(1, 18, 10).scale(0.027, 0.058, 0.058).translate(0.202, -0.019, z));
  }
  const frontTurn = [0.087, 0.173, 0.259].map((z) => face([
    [z, -0.067], [z + 0.051, -0.067], [z + 0.087, 0.036], [z + 0.031, 0.036]
  ], 0.193, 0.017, 0.005));
  const rearTurn = [-0.226, -0.066, 0.094].map((z) => face([
    [z, -0.085], [z + 0.056, -0.085], [z + 0.129, 0], [z + 0.061, 0.082],
    [z + 0.004, 0.082], [z + 0.069, 0]
  ], 0.193, 0.017, 0.005));
  return { reflectors: combine(reflectors), head: combine(head), frontTurn: combine(frontTurn), rearTurn: combine(rearTurn) };
}

function flareTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, 'rgba(255, 255, 255, .88)');
  gradient.addColorStop(0.21, 'rgba(255, 255, 255, .51)');
  gradient.addColorStop(0.52, 'rgba(255, 255, 255, .13)');
  gradient.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return new THREE.CanvasTexture(canvas);
}

function lightSpill(color: number, intensity: number, airborne = false) {
  return new THREE.ShaderMaterial({
    uniforms: { tint: { value: new THREE.Color(color) }, intensity: { value: intensity } },
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
    side: airborne ? THREE.DoubleSide : THREE.FrontSide,
    forceSinglePass: true,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      ${airborne ? 'varying vec3 vNormalView; varying vec3 vView;' : ''}
      void main() {
        vUv = uv;
        vec4 view = modelViewMatrix * vec4(position, 1.0);
        ${airborne ? 'vNormalView = normalMatrix * normal; vView = -view.xyz;' : ''}
        gl_Position = projectionMatrix * view;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 tint;
      uniform float intensity;
      varying vec2 vUv;
      ${airborne ? 'varying vec3 vNormalView; varying vec3 vView;' : ''}
      void main() {
        ${airborne ? `
          float distance = 1.0 - vUv.y;
          float facing = abs(dot(normalize(vNormalView), normalize(vView)));
          float alpha = pow(facing, 1.65);
          alpha *= smoothstep(0.0, 0.16, distance) * (1.0 - smoothstep(0.16, 1.0, distance));
        ` : `
          float distance = vUv.x;
          float spread = mix(0.28, 1.0, smoothstep(0.0, 0.83, distance));
          float lateral = abs(vUv.y * 2.0 - 1.0) / spread;
          float alpha = (1.0 - smoothstep(0.12, 1.0, lateral));
          alpha *= smoothstep(0.0, 0.23, distance) * (1.0 - smoothstep(0.27, 1.0, distance));
        `}
        gl_FragColor = vec4(tint, alpha * intensity);
        #include <colorspace_fragment>
      }
    `
  });
}

export function createCarLamps() {
  const effects = new THREE.Group();
  effects.name = 'car-lamp-effects';
  const channels = ['head', 'left', 'right'] as const;
  const channelEffects = { head: new THREE.Group(), left: new THREE.Group(), right: new THREE.Group() };
  const headColor = 0xa9eaff;
  const turnColor = 0xffa128;
  const emitter = (color: number, emissive: number) => new THREE.MeshStandardMaterial({
    color, emissive, emissiveIntensity: 0, roughness: 0.27, metalness: 0.24
  });
  const emitters = {
    head: emitter(0x42778b, headColor),
    left: emitter(0x704321, turnColor),
    right: emitter(0x704321, turnColor)
  };
  for (const channel of channels) {
    channelEffects[channel].name = `lamp-effects:${channel}`;
    channelEffects[channel].visible = false;
    effects.add(channelEffects[channel]);
  }

  const metal = new THREE.MeshStandardMaterial({ color: 0x627b8e, metalness: 0.82, roughness: 0.34 });
  const smoked = new THREE.MeshStandardMaterial({ color: 0x162732, metalness: 0.42, roughness: 0.27 });
  const optical = createOpticalGeometry();
  const assembly = (outline: Outline) => ({
    housing: face(outline, -0.17, 0.28, 0.038),
    trim: face(outline, 0.118, 0.043, 0.012, 0.97),
    inset: face(outline, 0.163, 0.028, 0.009, 0.89)
  });
  const front = assembly(frontOutline);
  const rear = assembly(rearOutline);

  const flareMap = flareTexture();
  const glare = (color: number, opacity: number) => new THREE.SpriteMaterial({
    map: flareMap, color, opacity, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false
  });
  const headFlare = glare(headColor, 0.72);
  const turnFlare = glare(turnColor, 0.77);
  const poolQuad = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2).translate(0.5, 0, 0);
  const headPool = lightSpill(headColor, 0.66);
  const turnPool = lightSpill(turnColor, 0.43);
  const beam = new THREE.CylinderGeometry(0.075, 1, 1, 20, 1, true).rotateZ(Math.PI / 2)
    .translate(0.5, 0, 0).scale(5.3, 0.28, 0.86).rotateZ(-0.164);
  const beamMaterial = lightSpill(headColor, 0.18, true);

  function attachEffects(origin: THREE.Vector3, end: -1 | 1, side: -1 | 1, channel: LampChannel) {
    const headlamp = channel === 'head';
    const offset = headlamp ? -0.166 : end === 1 ? 0.23 : 0;
    const light = new THREE.Group();
    light.position.copy(origin);
    light.position.x += end * 0.245;
    light.position.z += side * offset;
    light.rotation.y = (end === 1 ? 0 : Math.PI) - (headlamp ? 0 : end * side * 0.20);

    const flare = new THREE.Sprite(headlamp ? headFlare : turnFlare);
    flare.position.y = 0.018;
    flare.scale.set(headlamp ? 0.91 : 0.87, headlamp ? 0.58 : 0.52, 1);
    flare.renderOrder = 4;
    light.add(flare);

    const pool = new THREE.Mesh(poolQuad, headlamp ? headPool : turnPool);
    pool.position.set(0.25, 0.01 - origin.y, 0);
    pool.scale.set(headlamp ? 6.6 : 3.45, 1, headlamp ? 2.42 : 1.88);
    light.add(pool);

    if (headlamp) light.add(new THREE.Mesh(beam, beamMaterial));
    channelEffects[channel].add(light);
  }

  return {
    effects,
    build(origin: THREE.Vector3, end: -1 | 1, side: -1 | 1, turn: 'left' | 'right', housingMaterial: THREE.MeshStandardMaterial) {
      const isFront = end === 1;
      const geometry = isFront ? front : rear;
      const model = new THREE.Group();
      model.name = 'lamp-optics';
      model.rotation.y = isFront ? 0 : Math.PI;
      model.scale.z = end * side;
      const housing = new THREE.Mesh(geometry.housing, housingMaterial);
      model.add(housing, new THREE.Mesh(geometry.trim, metal), new THREE.Mesh(geometry.inset, smoked));
      if (isFront) {
        model.add(new THREE.Mesh(optical.reflectors, metal), new THREE.Mesh(optical.head, emitters.head));
        attachEffects(origin, end, side, 'head');
      }
      model.add(new THREE.Mesh(isFront ? optical.frontTurn : optical.rearTurn, emitters[turn]));
      attachEffects(origin, end, side, turn);
      return { model, housing };
    },
    update(state: LampControls) {
      for (const channel of channels) {
        const on = isLampOn(state, channel);
        channelEffects[channel].visible = on;
        emitters[channel].emissiveIntensity = on ? (channel === 'head' ? 4.8 : 3.6) : 0;
      }
    }
  };
}
