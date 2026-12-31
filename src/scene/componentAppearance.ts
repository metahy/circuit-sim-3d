import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export const TO220_TAB_BEVEL = 0.006;

/**
 * Single-shell dumbbell ceramic resistor body via LatheGeometry (zero internal end-cap disks!).
 * V coordinate is normalized linearly along the axial Y span [-halfL, +halfL] -> [0, 1]
 * so color bands paint onto exact axial positions with 360-degree symmetrical translucency.
 */
export function buildResistorLatheGeo(rBody: number, bodyLen: number): THREE.BufferGeometry {
  const halfL = bodyLen * 0.47;
  const rCap = rBody * 1.12;
  const rLead = 0.024;
  const yNeck = bodyLen * 0.27;
  const yCapStart = bodyLen * 0.34;
  const yCapEnd = bodyLen * 0.43;

  const pts: THREE.Vector2[] = [
    new THREE.Vector2(rLead, -halfL),
    new THREE.Vector2(rCap * 0.72, -halfL),
    new THREE.Vector2(rCap * 0.96, -halfL + 0.015),
    new THREE.Vector2(rCap, -yCapEnd),
    new THREE.Vector2(rCap, -yCapStart),
    new THREE.Vector2((rCap + rBody) * 0.5, -(yCapStart + yNeck) * 0.5),
    new THREE.Vector2(rBody, -yNeck),
    new THREE.Vector2(rBody, 0),
    new THREE.Vector2(rBody, yNeck),
    new THREE.Vector2((rCap + rBody) * 0.5, (yCapStart + yNeck) * 0.5),
    new THREE.Vector2(rCap, yCapStart),
    new THREE.Vector2(rCap, yCapEnd),
    new THREE.Vector2(rCap * 0.96, halfL - 0.015),
    new THREE.Vector2(rCap * 0.72, halfL),
    new THREE.Vector2(rLead, halfL)
  ];

  const geo = new THREE.LatheGeometry(pts, 20);
  const posAttr = geo.attributes.position;
  const uvAttr = geo.attributes.uv;
  const invSpan = 1 / (halfL * 2);
  for (let i = 0; i < posAttr.count; i++) {
    const y = posAttr.getY(i);
    uvAttr.setY(i, Math.max(0, Math.min(1, (y + halfL) * invSpan)));
  }
  uvAttr.needsUpdate = true;
  return geo;
}

/** Procedural resistor ceramic + 4 color-band CanvasTexture (cached per color signature!) */
export function createResistorBandTexture(bodyHex: number, bands: number[], bodyLen: number): THREE.CanvasTexture {
  const w = 64;
  const h = 256;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;

  const toCss = (hex: number) => `#${hex.toString(16).padStart(6, '0')}`;
  ctx.fillStyle = toCss(bodyHex);
  ctx.fillRect(0, 0, w, h);

  // Subtle axial shading near the bulbous end caps for realistic ceramic depth
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0.0, 'rgba(0,0,0,0.14)');
  grad.addColorStop(0.14, 'rgba(255,255,255,0.06)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.0)');
  grad.addColorStop(0.86, 'rgba(255,255,255,0.06)');
  grad.addColorStop(1.0, 'rgba(0,0,0,0.14)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  const halfL = bodyLen * 0.47;
  const bandXs = [-0.24, -0.09, 0.06, 0.24].map((t) => t * (bodyLen / 0.62));
  const bandWidthFrac = 0.056 / (halfL * 2);

  bands.forEach((hex, idx) => {
    if (idx >= bandXs.length) return;
    const vCenter = (bandXs[idx] + halfL) / (halfL * 2);
    // CanvasTexture default flipY=true: v=0 maps to bottom (y=h), v=1 maps to top (y=0)
    const yCenter = (1 - vCenter) * h;
    const bh = Math.max(4, bandWidthFrac * h);
    ctx.fillStyle = toCss(hex);
    ctx.fillRect(0, yCenter - bh * 0.5, w, bh);
  });

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Concave saddle-curved KCD1-101 boat rocker geometry (ExtrudeGeometry along Z, centered at X=0, Z=0, base at Y=0) */
export function buildConcaveRockerGeo(w: number, h: number, d: number): THREE.BufferGeometry {
  const hw = w * 0.5;
  const s = new THREE.Shape();
  s.moveTo(-hw * 0.88, 0);
  s.lineTo(hw * 0.88, 0);
  s.lineTo(hw, h);
  // Subtle concave thumb saddle across top
  s.quadraticCurveTo(0, h * 0.66, -hw, h);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, {
    depth: d - 0.016,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.008,
    bevelSegments: 2
  });
  g.translate(0, 0, -(d - 0.016) * 0.5);
  return applyCreasedNormals(g, Math.PI * 0.36);
}

/** Crisp white 'I / O' rocker switch cap texture */
export function createRockerCapTexture(bgHex: number): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = `#${bgHex.toString(16).padStart(6, '0')}`;
  ctx.fillRect(0, 0, w, h);

  // Subtle center shade to accentuate the concave curve
  const grad = ctx.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0, 'rgba(255,255,255,0.12)');
  grad.addColorStop(0.5, 'rgba(0,0,0,0.14)');
  grad.addColorStop(1, 'rgba(255,255,255,0.12)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(255,255,255,0.92)';
  ctx.lineWidth = 10;
  ctx.lineCap = 'round';
  // Left 'I' (ON)
  ctx.beginPath();
  ctx.moveTo(w * 0.25, h * 0.3);
  ctx.lineTo(w * 0.25, h * 0.7);
  ctx.stroke();
  // Right 'O' (OFF)
  ctx.beginPath();
  ctx.arc(w * 0.75, h * 0.5, 22, 0, Math.PI * 2);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Run Three.js toCreasedNormals at 10x scale so sub-0.01 bevel features (e.g. 0.006 chamfers)
 * never suffer spatial-hash collisions from BufferGeometryUtils's fixed 0.01 quantization grid.
 */
export function applyCreasedNormals(geo: THREE.BufferGeometry, creaseAngle: number): THREE.BufferGeometry {
  geo.scale(10, 10, 10);
  const out = toCreasedNormals(geo, creaseAngle);
  if (out !== geo) geo.dispose();
  out.scale(0.1, 0.1, 0.1);
  return out;
}

/** TO-220 aluminum tab with chamfered corners and a through-hole. */
export function buildHeatsinkTabGeo(w: number, h: number, thick: number, eyeY = h * 0.54): THREE.BufferGeometry {
  const hw = w * 0.5;
  const ch = Math.min(0.08, w * 0.12);
  const s = new THREE.Shape();
  s.moveTo(-hw, 0);
  s.lineTo(hw, 0);
  s.lineTo(hw, h - ch);
  s.lineTo(hw - ch, h);
  s.lineTo(-hw + ch, h);
  s.lineTo(-hw, h - ch);
  s.closePath();

  // Build circular hole from unique clockwise points (avoids absarc 0/2π duplicate vertex & degenerate Earcut tris)
  const holeR = Math.min(h * 0.26, w * 0.16);
  const holeSegs = 20;
  const hole = new THREE.Path();
  for (let i = 0; i < holeSegs; i++) {
    const a = -(i / holeSegs) * Math.PI * 2;
    const x = Math.cos(a) * holeR;
    const y = eyeY + Math.sin(a) * holeR;
    if (i === 0) hole.moveTo(x, y);
    else hole.lineTo(x, y);
  }
  hole.closePath();
  s.holes.push(hole);

  const g = new THREE.ExtrudeGeometry(s, {
    depth: thick,
    bevelEnabled: true,
    bevelThickness: TO220_TAB_BEVEL,
    bevelSize: TO220_TAB_BEVEL,
    bevelSegments: 1,
    curveSegments: 12
  });
  g.translate(0, 0, -thick * 0.5);
  // Keep 45° chamfered flat plate faces dead-flat while smoothing the 18°-step circular hole bore
  return applyCreasedNormals(g, Math.PI * 0.21);
}

/** Front marking shared by the TO-220 packages. */
export function createTo220Texture(modelId: string): THREE.CanvasTexture {
  const mosfet = modelId === 'mosfet-irlz44n';
  const w = 256;
  const h = 192;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#202a3b';
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
  ctx.lineWidth = 4;
  ctx.strokeRect(10, 10, w - 20, h - 20);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 42px monospace';
  ctx.fillText(mosfet ? 'IRLZ44N' : 'LM7805', w * 0.5, h * 0.32);

  ctx.fillStyle = '#38bdf8';
  ctx.font = '600 22px monospace';
  ctx.fillText(mosfet ? '55V · N-CHANNEL' : '+5.0V · 1.5A', w * 0.5, h * 0.58);

  ctx.fillStyle = '#94a3b8';
  ctx.font = 'bold 20px monospace';
  ctx.fillText(mosfet ? 'G     D     S' : 'IN   GND   OUT', w * 0.5, h * 0.82);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Single-shell radial electrolytic aluminum can with rolled lower crimp groove & chamfered top rim */
export function buildElectrolyticCanLatheGeo(r: number, h: number): THREE.BufferGeometry {
  const grooveY = h * 0.16;
  const grooveR = r * 0.935;
  const bevel = Math.min(0.024, r * 0.11);
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0.001, 0),
    new THREE.Vector2(r - bevel, 0),
    new THREE.Vector2(r, bevel),
    new THREE.Vector2(r, grooveY - 0.025),
    new THREE.Vector2(grooveR, grooveY),
    new THREE.Vector2(r, grooveY + 0.025),
    new THREE.Vector2(r, h - bevel),
    new THREE.Vector2(r - bevel, h),
    new THREE.Vector2(0.001, h)
  ];
  const geo = new THREE.LatheGeometry(pts, 26);
  const posAttr = geo.attributes.position;
  const uvAttr = geo.attributes.uv;
  const invH = 1 / Math.max(0.001, h);
  for (let i = 0; i < posAttr.count; i++) {
    uvAttr.setY(i, Math.max(0, Math.min(1, posAttr.getY(i) * invH)));
  }
  uvAttr.needsUpdate = true;
  return geo;
}

/** Stamped aluminum top cap with authentic K-vent / X-vent safety scoring lines */
export function createElecCapTopTexture(): THREE.CanvasTexture {
  const size = 192;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const cx = size * 0.5;
  const cy = size * 0.5;
  const grad = ctx.createRadialGradient(cx - 18, cy - 18, 6, cx, cy, size * 0.52);
  grad.addColorStop(0, '#f8fafc');
  grad.addColorStop(0.55, '#cbd5e1');
  grad.addColorStop(1, '#94a3b8');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Subtle concentric spun-aluminum rings
  ctx.strokeStyle = 'rgba(255,255,255,0.28)';
  ctx.lineWidth = 2;
  for (const rr of [34, 58, 78]) {
    ctx.beginPath();
    ctx.arc(cx, cy, rr, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Authentic stamped K-vent safety relief groove
  ctx.strokeStyle = 'rgba(51, 65, 85, 0.52)';
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - 46, cy);
  ctx.lineTo(cx + 46, cy);
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + 34, cy - 34);
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + 34, cy + 34);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Electrolytic capacitor sleeve texture with white negative stripe + downward arrows aligned to +Z (u=0/1)! */
export function createElectrolyticCapTexture(shortName: string, maxVoltage = 16): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, w, h);

  // White/silver negative polarity stripe centered right at u=0 / u=1 (+Z facing the negative lead!)
  const stripeHalfW = Math.round(w * 0.072);
  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(0, 0, stripeHalfW, h);
  ctx.fillRect(w - stripeHalfW, 0, stripeHalfW, h);

  // Bold dark minus signs + downward arrows pointing straight to the negative lead across the u=0/1 seam
  ctx.fillStyle = '#0f172a';
  const dashHalfW = Math.round(stripeHalfW * 0.62);
  for (const frac of [0.22, 0.52]) {
    ctx.fillRect(0, h * frac - 4, dashHalfW, 8);
    ctx.fillRect(w - dashHalfW, h * frac - 4, dashHalfW, 8);
  }
  const aw = Math.round(stripeHalfW * 0.58);
  const ayTop = Math.round(h * 0.72);
  const ayBot = Math.round(h * 0.88);
  ctx.beginPath();
  ctx.moveTo(0, ayTop);
  ctx.lineTo(aw, ayTop);
  ctx.lineTo(0, ayBot);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(w, ayTop);
  ctx.lineTo(w - aw, ayTop);
  ctx.lineTo(w, ayBot);
  ctx.closePath();
  ctx.fill();

  // Repeat the rating on both flanks, leaving the negative stripe clear.
  const capLabel = shortName.replace(/\s*电容$/, '');
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const x of [w * 0.29, w * 0.71]) {
    ctx.fillStyle = '#fbbf24';
    ctx.font = 'bold 26px monospace';
    ctx.fillText(capLabel, x, h * 0.36, w * 0.37);
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '600 20px monospace';
    ctx.fillText(`${maxVoltage}V`, x, h * 0.68);
  }

  // The bottom face shares v = 0 across the full radius.
  ctx.fillStyle = '#23262b';
  ctx.fillRect(0, h - 5, w, 5);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Seamless single-piece dipped-epoxy 104 ceramic disc capacitor via ExtrudeGeometry + smooth multi-segment bevel!
 * Unifies the circular coin disc and both organic teardrop lead sleeves into ONE continuous glossy shell,
 * with clean planar UVs on front/back faces so '104' prints directly onto the ceramic with ZERO sticker seam!
 */
export function buildCeramic104Geo(rOuter: number, thick: number, pinHalfSpan: number): THREE.BufferGeometry {
  const bevelSize = Math.min(0.022, rOuter * 0.11);
  const bevelThick = Math.min(0.044, thick * 0.36);
  const depth = Math.max(0.024, thick - bevelThick * 2);
  const R = Math.max(0.11, rOuter - bevelSize);
  const legX = pinHalfSpan;
  const legTipY = -(R + 0.008);
  const hwTip = 0.012;

  // Tangent-continuous dipped-epoxy sleeves: outer shoulder tapers monotonically inward from the disc rim
  // and inner meniscus keeps concave curvature gentler than bevelSize so ExtrudeGeometry never folds!
  const outerStartX = Math.min(R * 0.985, Math.max(legX + hwTip + 0.008, legX + 0.022));
  const outerAng = Math.acos(outerStartX / R);
  const innerStartX = Math.max(0.012, Math.min(R * 0.72, legX - 0.072));
  const innerAng = Math.acos(innerStartX / R);

  const outPx = Math.cos(outerAng) * R;
  const outPy = -Math.sin(outerAng) * R;
  const outTanLen = Math.max(0.02, (outPy - legTipY) * 0.44);
  const inPx = Math.cos(innerAng) * R;
  const inPy = -Math.sin(innerAng) * R;

  const s = new THREE.Shape();
  // Sweep counter-clockwise over the top of the disc from right shoulder to left shoulder
  const startA = -outerAng;
  const endA = Math.PI + outerAng;
  const topSteps = 22;
  for (let i = 0; i <= topSteps; i++) {
    const a = startA + (i / topSteps) * (endA - startA);
    const x = Math.cos(a) * R;
    const y = Math.sin(a) * R;
    if (i === 0) s.moveTo(x, y);
    else s.lineTo(x, y);
  }

  // Left dipped-epoxy lead sleeve: C1 tangent-continuous outer shoulder, gently rounded tip, wide inner fillet
  s.bezierCurveTo(
    -outPx + Math.sin(outerAng) * outTanLen * 0.3,
    outPy - Math.cos(outerAng) * outTanLen,
    -(legX + hwTip),
    legTipY + (outPy - legTipY) * 0.38,
    -(legX + hwTip),
    legTipY + 0.006
  );
  s.quadraticCurveTo(-legX, legTipY - 0.004, -(legX - hwTip), legTipY + 0.006);
  s.quadraticCurveTo(-(legX - hwTip + inPx) * 0.5, (legTipY + inPy) * 0.5 + 0.004, -inPx, inPy);

  // Smooth bottom belly arc between the two dipped sleeves
  const botStart = Math.PI + innerAng;
  const botEnd = Math.PI * 2 - innerAng;
  const botSteps = 6;
  for (let i = 1; i <= botSteps; i++) {
    const a = botStart + (i / botSteps) * (botEnd - botStart);
    s.lineTo(Math.cos(a) * R, Math.sin(a) * R);
  }

  // Right dipped-epoxy lead sleeve mirrored back to start
  s.quadraticCurveTo((legX - hwTip + inPx) * 0.5, (legTipY + inPy) * 0.5 + 0.004, legX - hwTip, legTipY + 0.006);
  s.quadraticCurveTo(legX, legTipY - 0.004, legX + hwTip, legTipY + 0.006);
  s.bezierCurveTo(
    legX + hwTip,
    legTipY + (outPy - legTipY) * 0.38,
    outPx - Math.sin(outerAng) * outTanLen * 0.3,
    outPy - Math.cos(outerAng) * outTanLen,
    outPx,
    outPy
  );
  s.closePath();

  const g = new THREE.ExtrudeGeometry(s, {
    depth,
    bevelEnabled: true,
    bevelThickness: bevelThick,
    bevelSize,
    bevelSegments: 3,
    curveSegments: 6
  });
  g.translate(0, 0, -depth * 0.5);
  g.computeVertexNormals();

  // Remap UVs so front/back flat faces get crisp upright '104' text while beveled rims sample pure ceramic orange!
  const pos = g.attributes.position;
  const norm = g.attributes.normal;
  const uv = g.attributes.uv;
  const uvSpan = rOuter * 2.05;
  for (let i = 0; i < pos.count; i++) {
    const nz = norm.getZ(i);
    if (Math.abs(nz) > 0.72) {
      const px = pos.getX(i);
      const py = pos.getY(i);
      let u = px / uvSpan + 0.5;
      const v = py / uvSpan + 0.5;
      if (nz < 0) u = 1 - u; // Upright left-to-right on back face too
      uv.setXY(i, Math.max(0.02, Math.min(0.98, u)), Math.max(0.02, Math.min(0.98, v)));
    } else {
      // Sample solid glossy ceramic corner pixel so silkscreen text never bleeds onto the rounded edge
      uv.setXY(i, 0.02, 0.02);
    }
  }
  uv.needsUpdate = true;
  // Average vertex normals across shared positions at high hash precision so bevels shade silky-smooth
  return applyCreasedNormals(g, Math.PI * 0.45);
}

/** Glossy dipped ceramic orange texture with laser-printed '104' & authentic ceramic underline */
export function createCeramic104Texture(): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;

  // Warm authentic dipped ceramic disc ochre-orange
  ctx.fillStyle = '#e59a2d';
  ctx.fillRect(0, 0, size, size);

  // Crisp charcoal '104' marking centered cleanly on the coin face
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#1e1b18';
  ctx.font = 'bold 54px monospace';
  ctx.fillText('104', size * 0.5, size * 0.48);

  // Classic thin underline bar printed below '104' on real ceramic disc capacitors
  ctx.fillRect(size * 0.34, size * 0.62, size * 0.32, 6);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Chamfered cylindrical battery cell with rolled top/bottom shoulder crimps */
export function buildBatteryCellLatheGeo(r: number, len: number): THREE.BufferGeometry {
  const hl = len * 0.5;
  const bevel = Math.min(0.032, r * 0.16);
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0.001, -hl),
    new THREE.Vector2(r - bevel, -hl),
    new THREE.Vector2(r, -hl + bevel),
    new THREE.Vector2(r, hl - bevel),
    new THREE.Vector2(r - bevel, hl),
    new THREE.Vector2(0.001, hl)
  ];
  const g = new THREE.LatheGeometry(pts, 24);
  const posAttr = g.attributes.position;
  const uvAttr = g.attributes.uv;
  const invLen = 1 / Math.max(0.001, len);
  for (let i = 0; i < posAttr.count; i++) {
    uvAttr.setY(i, Math.max(0, Math.min(1, (posAttr.getY(i) + hl) * invLen)));
  }
  uvAttr.needsUpdate = true;
  g.rotateZ(Math.PI / 2);
  return g;
}

/** High-contrast cylindrical battery wrap texture (18650 cobalt blue or AA charcoal + copper band) */
export function createBatteryCellTexture(is18650: boolean): THREE.CanvasTexture {
  const w = 256;
  const h = 256;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = is18650 ? '#1d4ed8' : '#1e293b';
  ctx.fillRect(0, 0, w, h);

  // Authentic metallic shoulder band near positive end
  ctx.fillStyle = is18650 ? '#60a5fa' : '#d97706';
  ctx.fillRect(0, 0, w, Math.round(h * 0.24));
  ctx.fillStyle = is18650 ? '#eff6ff' : '#fef3c7';
  ctx.fillRect(0, Math.round(h * 0.24), w, 6);

  // Subtle dark negative collar band
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, Math.round(h * 0.88), w, Math.round(h * 0.12));

  // Crisp printed voltage & polarity markings aligned to u=0.25 (+Y top face after rotateZ(PI/2)!)
  const topU = w * 0.25;
  ctx.save();
  ctx.translate(topU, h * 0.56);
  ctx.rotate(Math.PI / 2);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 26px monospace';
  ctx.fillText(is18650 ? '18650 Li-Ion' : 'AA ALKALINE', 0, -14);
  ctx.fillStyle = is18650 ? '#bae6fd' : '#fcd34d';
  ctx.font = 'bold 20px monospace';
  ctx.fillText(is18650 ? '3.7V' : '1.5V', 0, 14);
  ctx.restore();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 30px monospace';
  ctx.fillText('+', topU, h * 0.12);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Chamfered stamped-steel DC motor can with front bearing boss ring */
export function buildMotorCanLatheGeo(r: number, len: number, bossH: number): THREE.BufferGeometry {
  const hl = len * 0.5;
  const ch = Math.min(0.055, r * 0.14);
  const bossR = r * 0.36;
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0.001, -hl),
    new THREE.Vector2(r - ch * 0.5, -hl),
    new THREE.Vector2(r, -hl + ch * 0.5),
    new THREE.Vector2(r, hl - ch),
    new THREE.Vector2(r - ch, hl),
    new THREE.Vector2(bossR + 0.02, hl),
    new THREE.Vector2(bossR, hl + bossH),
    new THREE.Vector2(0.001, hl + bossH)
  ];
  const g = new THREE.LatheGeometry(pts, 28);
  const position = g.getAttribute('position');
  const uv = g.getAttribute('uv');
  for (let i = 0; i < position.count; i++) {
    uv.setY(i, THREE.MathUtils.clamp((position.getY(i) + hl) / len, 0, 1));
  }
  g.rotateZ(-Math.PI / 2);
  return g;
}

export function createMotorCanTexture(marking?: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#27313d';
  for (const x of [0, canvas.width / 2, canvas.width]) {
    ctx.beginPath();
    ctx.roundRect(x - 5, 23, 10, 36, 3);
    ctx.fill();
  }
  if (marking) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 15px monospace';
    for (const x of [64, 192]) {
      ctx.save();
      ctx.translate(x, 65);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(marking, 0, 0);
      ctx.restore();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function flattenMotorCan(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const position = geometry.getAttribute('position');
  const flatSide = 0.76;
  for (let i = 0; i < position.count; i++) {
    position.setY(i, THREE.MathUtils.clamp(position.getY(i), -flatSide, flatSide) / flatSide);
  }
  geometry.computeVertexNormals();
  return geometry;
}

export function buildDipBodyGeo(w: number, h: number, d: number): THREE.BufferGeometry {
  const bevel = 0.012;
  const x = w / 2 - bevel;
  const z = d / 2 - bevel;
  const notch = 0.092;
  const shape = new THREE.Shape();
  shape.moveTo(-x, -z);
  shape.lineTo(x, -z);
  shape.lineTo(x, z);
  shape.lineTo(-x, z);
  shape.lineTo(-x, notch);
  shape.absarc(-x, 0, notch, Math.PI / 2, -Math.PI / 2, true);
  shape.closePath();
  return new THREE.ExtrudeGeometry(shape, {
    depth: h - 2 * bevel,
    bevelSize: bevel,
    bevelThickness: bevel,
    bevelSegments: 1,
    curveSegments: 5
  }).rotateX(-Math.PI / 2).translate(0, bevel, 0);
}

/** Printed symbols follow the saddle surface across the full rocker travel. */
export function buildRockerPrintGeo(width: number, height: number, depth: number): THREE.BufferGeometry {
  const geometry = new THREE.PlaneGeometry(width * 0.86, depth * 0.78, 12, 1);
  geometry.rotateX(-Math.PI / 2);
  const position = geometry.attributes.position;
  for (let i = 0; i < position.count; i++) {
    const u = Math.abs(position.getX(i)) / (width * 0.5);
    position.setY(i, height * (0.83 + 0.17 * u * u) + 0.012);
  }
  geometry.computeVertexNormals();
  return geometry;
}
