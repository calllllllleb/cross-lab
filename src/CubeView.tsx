// XuShuxi — Three.js renders cubing.js sticker data; layer rotation is presentation only.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KPattern } from 'cubing/kpuzzle';
import {
  AmbientLight, BackSide, Box3, BoxGeometry, CanvasTexture, Color, DirectionalLight, ExtrudeGeometry, Group,
  HemisphereLight, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, MeshStandardMaterial, PerspectiveCamera,
  Quaternion, Raycaster, Scene, Shape, ShapeGeometry, SRGBColorSpace, Vector2, Vector3, WebGLRenderer,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { orbitNames, positionOf, stickers, vectors, type Face, type Orbit, type Piece, type Turn } from './cube.ts';

export type CubeOrientation = { pose?: Quaternion; angledView?: boolean; smoothPose?: boolean; allowOrbit?: boolean };
export type CubeTransition = {
  before: KPattern;
  after: KPattern;
  move: Turn;
  durationMs?: number;
  ccw?: boolean;
  slice?: { axis: Face; angle: number; coreDelta: Quaternion };
};
type Props = CubeOrientation & {
  pattern: KPattern; highlights?: Piece[];
  motion?: { before: KPattern; move: Turn }; label: string; cameraReset?: number;
  transitions?: CubeTransition[]; seekKey?: string;
  frontCentered?: boolean;
  defaultWhiteTop?: boolean;
  calibration?: { canStart: boolean; start?: () => void; confirm: (displayed: Quaternion) => boolean };
};

// Modern GAN-inspired high-contrast speedcube palette (white-bottom, green-front frame).
const cubePalette: Record<Face, string> = {
  U: '#fcd34d',
  D: '#f8fafc',
  R: '#fb923c',
  L: '#ef4444',
  F: '#22c55e',
  B: '#3b82f6',
};

function roundedRectShape(size: number, radius: number) {
  const s = new Shape();
  const h = size / 2;
  const r = Math.min(radius, h);
  s.moveTo(-h + r, -h);
  s.lineTo(h - r, -h);
  s.quadraticCurveTo(h, -h, h, -h + r);
  s.lineTo(h, h - r);
  s.quadraticCurveTo(h, h, h - r, h);
  s.lineTo(-h + r, h);
  s.quadraticCurveTo(-h, h, -h, h - r);
  s.lineTo(-h, -h + r);
  s.quadraticCurveTo(-h, -h, -h + r, -h);
  return s;
}

const up = new Vector3(0, 0, 1);
// This sphere encloses every cubie, including during a layer turn.
const cubeHalfSize = 1.5;
const cubeRadius = Math.sqrt(3) * cubeHalfSize;
const cubeBounds = new Box3(
  new Vector3().setScalar(-cubeHalfSize), new Vector3().setScalar(cubeHalfSize),
);
const home = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.32)
  .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -0.48));

type PooledRenderer = { renderer: WebGLRenderer; timer: number };
const rendererPool: PooledRenderer[] = [];

function acquireRenderer() {
  while (rendererPool.length) {
    const entry = rendererPool.pop()!;
    window.clearTimeout(entry.timer);
    if (!entry.renderer.getContext().isContextLost()) {
      entry.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      return entry.renderer;
    }
    entry.renderer.dispose();
  }
  const renderer = new WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  return renderer;
}

function releaseRenderer(renderer: WebGLRenderer) {
  renderer.domElement.remove();
  if (rendererPool.length < 2 && !renderer.getContext().isContextLost()) {
    renderer.clear();
    const entry: PooledRenderer = {
      renderer,
      timer: window.setTimeout(() => {
        const idx = rendererPool.indexOf(entry);
        if (idx >= 0) rendererPool.splice(idx, 1);
        renderer.dispose();
        renderer.forceContextLoss();
      }, 30_000),
    };
    rendererPool.push(entry);
    return;
  }
  renderer.dispose();
  window.setTimeout(() => renderer.forceContextLoss(), 0);
}

function createGhostBoxTexture() {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Cool slate interior back walls with crisp 3x3 cell grid (BackSide-only: never clouds the front).
    ctx.fillStyle = '#3c4758';
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = '#151c26';
    ctx.lineWidth = 5;
    for (const i of [1, 2]) {
      const p = Math.round((size * i) / 3);
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, size);
      ctx.moveTo(0, p);
      ctx.lineTo(size, p);
      ctx.stroke();
    }
    ctx.lineWidth = 9;
    ctx.strokeRect(0, 0, size, size);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

let sharedAssets: {
  bodyGeometry: RoundedBoxGeometry;
  tileGeometry: ExtrudeGeometry;
  markGeometry: ShapeGeometry;
  ghostBoxGeometry: BoxGeometry;
  ghostBoxMaterial: MeshLambertMaterial;
  bodyMaterial: MeshStandardMaterial;
  markers: Record<'cross' | 'edge' | 'corner', MeshBasicMaterial>;
  bright: Record<Face, MeshStandardMaterial>;
  dimmed: Record<Face, MeshStandardMaterial>;
  extractCenter: Record<Face, MeshStandardMaterial>;
} | null = null;

function getSharedAssets() {
  if (sharedAssets) return sharedAssets;
  const dimTarget = new Color('#475569');
  const bright = {} as Record<Face, MeshStandardMaterial>;
  const dimmed = {} as Record<Face, MeshStandardMaterial>;
  const extractCenter = {} as Record<Face, MeshStandardMaterial>;
  for (const face of Object.keys(cubePalette) as Face[]) {
    bright[face] = new MeshStandardMaterial({ color: cubePalette[face], roughness: 0.22, metalness: 0.03 });
    dimmed[face] = new MeshStandardMaterial({
      color: new Color(cubePalette[face]).lerp(dimTarget, 0.72),
      roughness: 0.44,
      metalness: 0.02,
    });
    extractCenter[face] = new MeshStandardMaterial({
      color: cubePalette[face],
      roughness: 0.26,
      metalness: 0.02,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
  }
  const tileGeometry = new ExtrudeGeometry(roundedRectShape(0.856, 0.12), {
    depth: 0.020,
    bevelEnabled: true,
    bevelThickness: 0.012,
    bevelSize: 0.018,
    bevelSegments: 2,
    curveSegments: 5,
  });
  sharedAssets = {
    bodyGeometry: new RoundedBoxGeometry(0.930, 0.930, 0.930, 2, 0.11),
    tileGeometry,
    markGeometry: new ShapeGeometry(roundedRectShape(0.922, 0.14), 5),
    ghostBoxGeometry: new BoxGeometry(3.02, 3.02, 3.02),
    ghostBoxMaterial: new MeshLambertMaterial({
      map: createGhostBoxTexture(),
      transparent: true,
      opacity: 0.64,
      side: BackSide,
      depthWrite: false,
    }),
    bodyMaterial: new MeshStandardMaterial({ color: '#262a33', roughness: 0.48, metalness: 0.06 }),
    markers: {
      cross: new MeshBasicMaterial({ color: '#fde047' }),
      edge: new MeshBasicMaterial({ color: '#2dd4bf' }),
      corner: new MeshBasicMaterial({ color: '#f472b6' }),
    },
    bright,
    dimmed,
    extractCenter,
  };
  return sharedAssets;
}

function stage(host: HTMLDivElement, useCameraViews: boolean) {
  const scene = new Scene();
  const camera = new PerspectiveCamera(14, 1, 0.5, 180);
  const cameraDirection = up.clone();
  let dirty = true;
  function fitCamera() {
    // Fit the sphere on the shorter viewport axis with a small edge margin.
    const halfFov = camera.fov * Math.PI / 360;
    const fitAngle = Math.atan(Math.tan(halfFov) * Math.min(1, camera.aspect) * 0.92);
    camera.position.copy(cameraDirection).multiplyScalar(cubeRadius / Math.sin(fitAngle));
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    dirty = true;
  }
  const renderer = acquireRenderer();
  host.append(renderer.domElement);
  renderer.domElement.setAttribute('aria-hidden', 'true');

  // Fixed, deterministic studio 3-point lighting for crisp depth and plastic sheen.
  const ambient = new AmbientLight(0xffffff, 1.45);
  const hemi = new HemisphereLight(0xffffff, 0xcbd5e1, 0.68);
  const key = new DirectionalLight(0xfffdf8, 1.25);
  key.position.set(5.5, 8.5, 10.5);
  const fill = new DirectionalLight(0xe0eeff, 0.55);
  fill.position.set(-7, -2.5, 6);
  const rim = new DirectionalLight(0xffffff, 0.42);
  rim.position.set(-2, 7, -8);
  scene.add(ambient, hemi, key, fill, rim);

  const view = new Group();
  const grip = new Group();
  const layer = new Group();
  if (!useCameraViews) view.quaternion.copy(home);
  scene.add(view);
  view.add(grip);
  grip.add(layer);

  const {
    bodyGeometry, tileGeometry, markGeometry, ghostBoxGeometry, ghostBoxMaterial,
    bodyMaterial, markers, bright, dimmed, extractCenter,
  } = getSharedAssets();
  const ghostBox = new Mesh(ghostBoxGeometry, ghostBoxMaterial);
  ghostBox.visible = false;
  ghostBox.renderOrder = 0;
  grip.add(ghostBox);
  const cubies = (Object.keys(orbitNames) as Orbit[]).flatMap(orbit =>
    orbitNames[orbit].map((name, position) => {
      const group = new Group();
      group.position.fromArray(positionOf(name));
      const body = new Mesh(bodyGeometry, bodyMaterial);
      group.add(body);
      grip.add(group);
      const planes = [...name].map(side => {
        const n = new Vector3(...vectors[side as Face]);
        const mark = new Mesh(markGeometry, markers.cross);
        const tile = new Mesh(tileGeometry, bright.U);
        mark.quaternion.setFromUnitVectors(up, n);
        tile.quaternion.copy(mark.quaternion);
        mark.position.copy(n).multiplyScalar(0.469);
        tile.position.copy(n).multiplyScalar(0.462);
        group.add(mark, tile);
        return { mark, tile };
      });
      return { orbit, position, group, body, planes };
    }));
  const applySize = () => {
    const { clientWidth: w, clientHeight: h } = host;
    if (!w || !h) return;
    camera.aspect = w / h;
    fitCamera();
    // CSS fills the exact layout box, including fractional pixels on narrow screens.
    renderer.setSize(w, h, false);
    dirty = true;
  };
  applySize();
  const size = new ResizeObserver(applySize);
  size.observe(host);
  let lastState: KPattern | undefined;
  let lastSeek: string | undefined;
  let lastTransitions: CubeTransition[] | undefined;
  let targetPose: Quaternion | undefined;
  let hasInitialPose = false;
  let smoothPose = true;
  let allowOrbit = false;
  let returningView = false;
  let preview: Quaternion | null = null;
  const queue: CubeTransition[] = [];
  let animation: { turn: CubeTransition; axis: Vector3; angle: number; start: number; duration: number } | null = null;
  const paint = (pattern: KPattern, highlights: Piece[]) => {
    const hasHighlights = highlights.length > 0;
    const crossExtract = hasHighlights && highlights.every(piece => piece.role === 'cross');
    ghostBox.visible = crossExtract;
    const ids = new Map(highlights.map(piece => [piece.orbit + piece.index, piece.role]));
    for (const { orbit, position, body, planes } of cubies) {
      const id = ids.get(orbit + pattern.patternData[orbit].pieces[position]);
      const pieceStickers = stickers(pattern, orbit, position);
      if (crossExtract) {
        // Hollow shell extraction (CubeStation style): hide all dark cubie bodies so back-wall Cross
        // edges and the white D center shine unobstructed inside the BackSide 3x3 slate box.
        const isCrossEdge = !!id;
        const centerColor = orbit === 'CENTERS' ? pieceStickers[0]?.color : undefined;
        const isWhiteCenter = centerColor === 'D';
        const isSideCenter = !!centerColor && centerColor !== 'U' && !isWhiteCenter;
        body.visible = false;
        pieceStickers.forEach(({ color }, i) => {
          const tile = planes[i].tile;
          if (isCrossEdge || isWhiteCenter) {
            tile.visible = true;
            tile.material = bright[color];
            tile.renderOrder = 1;
          } else if (isSideCenter) {
            tile.visible = true;
            tile.material = extractCenter[color];
            tile.renderOrder = 2;
          } else {
            tile.visible = false;
          }
          planes[i].mark.visible = false;
        });
      } else {
        const isTarget = !hasHighlights || !!id;
        body.visible = true;
        body.material = bodyMaterial;
        body.renderOrder = 1;
        pieceStickers.forEach(({ color }, i) => {
          const tile = planes[i].tile;
          tile.visible = true;
          tile.material = isTarget ? bright[color] : dimmed[color];
          tile.renderOrder = 1;
          planes[i].mark.visible = false;
        });
      }
    }
    dirty = true;
  };
  let marks: Piece[] = [];
  const pendingCore = new Quaternion();
  const desiredPose = new Quaternion();
  function desiredGripPose(base: Quaternion) {
    pendingCore.identity();
    if (animation?.turn.slice) pendingCore.multiply(animation.turn.slice.coreDelta);
    for (const turn of queue) if (turn.slice) pendingCore.multiply(turn.slice.coreDelta);
    if (pendingCore.w === 1 && pendingCore.x === 0 && pendingCore.y === 0 && pendingCore.z === 0) return base;
    return desiredPose.copy(base).multiply(pendingCore.invert()).normalize();
  }
  function settle(pattern: KPattern, coreDelta?: Quaternion) {
    for (const { group } of cubies) if (group.parent !== grip) grip.add(group);
    layer.quaternion.identity();
    if (coreDelta) grip.quaternion.multiply(coreDelta).normalize();
    paint(pattern, marks);
  }
  function nextAnimation(at: number) {
    const turn = queue.shift();
    if (!turn) return null;
    const axis = new Vector3(...vectors[(turn.slice?.axis ?? turn.move[0]) as Face]);
    for (const { group } of cubies) {
      const proj = group.position.dot(axis);
      if (turn.slice ? Math.abs(proj) < 0.5 : proj > 0.5) layer.add(group);
    }
    const angle = turn.slice
      ? turn.slice.angle
      : turn.move.endsWith('2')
        ? (turn.ccw ? Math.PI : -Math.PI)
        : turn.move.endsWith("'") ? Math.PI / 2 : -Math.PI / 2;
    // Shorten waiting turns without changing the speed of a turn already in flight.
    const base = turn.durationMs !== undefined && Number.isFinite(turn.durationMs) ? turn.durationMs : 125;
    const duration = Math.max(45, Math.min(140, base / (1 + 0.35 * queue.length)));
    return { turn, axis, angle, start: at, duration };
  }
  const show = ({ pattern, motion, transitions, seekKey, highlights = [], pose, smoothPose: smooth = true, allowOrbit: orbit = false }: Props) => {
    targetPose = pose;
    smoothPose = smooth;
    allowOrbit = orbit;
    const marksChanged = marks.length !== highlights.length || marks.some((p, i) => p.name !== highlights[i].name);
    marks = highlights;
    const sameSeek = seekKey === lastSeek;
    // lastState is the requested destination, including turns still in the queue.
    const incoming = transitions ?? (motion && lastState !== pattern ? [{ ...motion, after: pattern }] : []);
    if (sameSeek && (!transitions || transitions !== lastTransitions) && incoming.at(-1)?.after === pattern &&
        incoming.every((turn, i) => turn.before === (i === 0 ? lastState : incoming[i - 1].after))) {
      queue.push(...incoming);
      if (marksChanged) paint(animation?.turn.before ?? queue[0].before, marks);
    } else if (!sameSeek || lastState !== pattern) {
      queue.length = 0;
      animation = null;
      settle(pattern);
    } else if (marksChanged) paint(animation?.turn.before ?? queue[0]?.before ?? pattern, marks);
    lastState = pattern;
    lastSeek = seekKey;
    lastTransitions = transitions;
    // Only snap immediately on first mount or when smoothing is explicitly disabled.
    if (pose && !preview) {
      const snapped = desiredGripPose(pose);
      if (!hasInitialPose || (!smooth && grip.quaternion.angleTo(snapped) > 0.0003)) {
        grip.quaternion.copy(snapped);
        dirty = true;
      }
      hasInitialPose = true;
    } else if (!pose) {
      hasInitialPose = false;
    }
  };
  const canvas = renderer.domElement;
  const raycaster = new Raycaster();
  function faceCenter(x: number, y: number, rect: DOMRect) {
    camera.updateMatrixWorld();
    if (preview) grip.quaternion.copy(preview);
    grip.updateWorldMatrix(true, false);
    raycaster.setFromCamera(new Vector2(
      2 * (x - rect.left) / rect.width - 1, 1 - 2 * (y - rect.top) / rect.height,
    ), camera);
    const worldToCube = new Matrix4().copy(grip.matrixWorld).invert();
    // A solid box lets clicks in the seams resolve to the same face as its stickers.
    const hit = raycaster.ray.clone().applyMatrix4(worldToCube).intersectBox(cubeBounds, new Vector3());
    if (!hit) return null;
    const axis = hit.toArray().findIndex(value => Math.abs(value) >= cubeHalfSize - 1e-6);
    if (axis < 0) return null;
    const center = new Vector3().setComponent(axis, Math.sign(hit.getComponent(axis)) * cubeHalfSize);
    center.applyMatrix4(grip.matrixWorld).project(camera);
    return new Vector2(
      rect.left + (1 + center.x) * rect.width / 2,
      rect.top + (1 - center.y) * rect.height / 2,
    );
  }

  // Project onto a virtual sphere centered on the model. A tangent
  // hyperbolic extension keeps motion smooth and responsive past its rim.
  function spherePoint(x: number, y: number, rect: DOMRect) {
    const radius = Math.min(rect.width, rect.height) * 0.40;
    const u = (x - rect.left - rect.width / 2) / radius;
    const v = (rect.top + rect.height / 2 - y) / radius;
    const distanceSquared = u * u + v * v;
    const z = distanceSquared <= 0.5 ? Math.sqrt(1 - distanceSquared) : 0.5 / Math.sqrt(distanceSquared);
    return new Vector3(u, v, z).normalize();
  }

  let drag: {
    id: number; rect: DOMRect; offset: Vector2; from: Vector3; start: Quaternion; camera: Quaternion;
  } | null = null;
  const dragStart = (e: PointerEvent) => {
    if (e.button !== 0 || drag || (targetPose && !allowOrbit && !preview)) return;
    returningView = false;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const cameraFrame = camera.quaternion.clone();
    const pointer = new Vector2(e.clientX, e.clientY);
    const anchor = faceCenter(pointer.x, pointer.y, rect) ?? pointer;
    drag = {
      id: e.pointerId, rect, camera: cameraFrame,
      // Translate the whole gesture to the face center without moving the cursor.
      offset: anchor.clone().sub(pointer),
      from: spherePoint(anchor.x, anchor.y, rect).applyQuaternion(cameraFrame),
      start: (preview ?? view.quaternion).clone(),
    };
    canvas.setPointerCapture(e.pointerId);
  };
  const dragMove = (e: PointerEvent) => {
    if (!drag || drag.id !== e.pointerId) return;
    const to = spherePoint(e.clientX + drag.offset.x, e.clientY + drag.offset.y, drag.rect)
      .applyQuaternion(drag.camera);
    const rotation = new Quaternion().setFromUnitVectors(drag.from, to);
    // Use total motion since pointer-down so event rate doesn't affect the pose.
    (preview ?? view.quaternion).copy(drag.start).premultiply(rotation).normalize();
    dirty = true;
  };
  const dragEnd = (e: PointerEvent) => {
    if (drag?.id === e.pointerId) drag = null;
  };
  canvas.addEventListener('pointerdown', dragStart);
  canvas.addEventListener('pointermove', dragMove);
  canvas.addEventListener('lostpointercapture', dragEnd);
  const neutral = new Quaternion();
  const whiteTopPose = new Quaternion(0, 0, 1, 0);
  const savedView = new Quaternion();
  let restPose = neutral;
  let raf = 0;
  let previous = 0;
  const draw = (at: number) => {
    if (preview) {
      grip.quaternion.copy(preview);
    } else {
      if (targetPose && !allowOrbit && !view.quaternion.equals(neutral)) {
        view.quaternion.identity();
        returningView = false;
        dirty = true;
      } else if (returningView && !drag) {
        const restView = targetPose || useCameraViews ? neutral : home;
        const vAngle = view.quaternion.angleTo(restView);
        if (vAngle > 0.0005) {
          const dt = Math.min(64, Math.max(1, at - previous));
          view.quaternion.slerp(restView, 1 - Math.exp(-dt / 42));
          dirty = true;
        } else {
          view.quaternion.copy(restView);
          returningView = false;
          dirty = true;
        }
      }
      const desired = targetPose ? desiredGripPose(targetPose) : restPose;
      const angle = grip.quaternion.angleTo(desired);
      if (angle > 0.0003) {
        if (smoothPose) {
          const dt = Math.min(64, Math.max(1, at - previous));
          const tau = angle > 0.45 ? 58 : 34;
          grip.quaternion.slerp(desired, 1 - Math.exp(-dt / tau));
        } else {
          grip.quaternion.copy(desired);
        }
        dirty = true;
      }
    }
    previous = at;
    animation ??= nextAnimation(at);
    if (animation) {
      const t = Math.min(1, (at - animation.start) / animation.duration);
      layer.quaternion.setFromAxisAngle(animation.axis, animation.angle * (1 - (1 - t) ** 2));
      dirty = true;
      if (t === 1) {
        settle(animation.turn.after, animation.turn.slice?.coreDelta);
        animation = nextAnimation(at);
      }
    }
    if (dirty) {
      renderer.render(scene, camera);
      dirty = false;
    }
    raf = requestAnimationFrame(draw);
  };
  raf = requestAnimationFrame(draw);
  return {
    show,
    setAngle(angled: boolean, frontCentered = false) {
      cameraDirection.set(
        angled && !frontCentered ? 0.48 : 0,
        angled ? (frontCentered ? 0.28 : 0.42) : 0,
        1,
      ).normalize();
      fitCamera();
    },
    setDefaultWhiteTop(enabled: boolean) {
      restPose = enabled ? whiteTopPose : neutral;
      if (!targetPose && !preview) {
        grip.quaternion.copy(restPose);
        dirty = true;
      }
    },
    reset(smooth = false) {
      if (smooth && !drag) {
        returningView = true;
      } else {
        returningView = false;
        view.quaternion.copy(targetPose || useCameraViews ? neutral : home);
      }
      dirty = true;
    },
    startCalibration() {
      savedView.copy(view.quaternion);
      preview = view.quaternion.clone().multiply(grip.quaternion);
      view.quaternion.identity();
      dirty = true;
    },
    endCalibration(confirm?: (displayed: Quaternion) => boolean) {
      if (!preview || (confirm && !confirm(preview))) return false;
      if (confirm) grip.quaternion.copy(preview);
      else if (!targetPose) view.quaternion.copy(savedView);
      preview = null;
      drag = null;
      dirty = true;
      return true;
    },
    dispose() {
      cancelAnimationFrame(raf);
      size.disconnect();
      canvas.removeEventListener('pointerdown', dragStart);
      canvas.removeEventListener('pointermove', dragMove);
      canvas.removeEventListener('lostpointercapture', dragEnd);
      releaseRenderer(renderer);
    },
  };
}

export function CubeView(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const api = useRef<ReturnType<typeof stage> | null>(null);
  const [failure, setFailure] = useState(false);
  const [calibrating, setCalibrating] = useState(false);
  const hasCalibration = !!props.calibration;
  const useCameraViews = props.angledView !== undefined;
  useLayoutEffect(() => {
    try { api.current = stage(host.current!, useCameraViews); }
    catch { setFailure(true); }
    return () => { api.current?.dispose(); api.current = null; };
  }, [useCameraViews]);
  useLayoutEffect(() => {
    api.current?.setAngle(props.angledView ?? false, props.frontCentered ?? false);
  }, [props.angledView, props.frontCentered]);
  useLayoutEffect(() => {
    api.current?.setDefaultWhiteTop(props.defaultWhiteTop ?? false);
  }, [props.defaultWhiteTop]);
  useEffect(() => {
    if (!hasCalibration && calibrating) {
      api.current?.endCalibration();
      api.current?.reset();
      setCalibrating(false);
    }
  }, [hasCalibration, calibrating]);
  const { pattern, motion, transitions, seekKey, highlights, pose, smoothPose, allowOrbit } = props;
  useLayoutEffect(() => {
    api.current?.show({ pattern, motion, transitions, seekKey, highlights, pose, smoothPose, allowOrbit, label: '' });
  }, [pattern, motion?.before, motion?.move, transitions, seekKey, highlights, pose, smoothPose, allowOrbit, useCameraViews]);
  const didMountReset = useRef(false);
  useEffect(() => {
    if (!didMountReset.current) { didMountReset.current = true; return; }
    api.current?.reset(true);
  }, [props.cameraReset]);
  return <>
    <div className="cube-canvas" ref={host} role="img" aria-label={props.label}>
      {!failure && <div className="cube-shadow" aria-hidden="true" />}
      {failure && <p className="cube-error">三维显示需要 WebGL。请开启浏览器的图形加速后重载。</p>}
    </div>
    {props.calibration && !failure && <div className={'pose-controls' + (calibrating ? ' is-calibrating' : '')}>
      {calibrating ? <>
        <p>稳住实体魔方，拖动模型让正面和顶面中心色一致</p>
        <div className="actions">
          <button className="btn ghost sm" onClick={() => {
            api.current?.endCalibration();
            setCalibrating(false);
          }}>取消</button>
          <button className="btn primary sm" onClick={() => {
            if (api.current?.endCalibration(props.calibration?.confirm)) setCalibrating(false);
          }}>确认方向</button>
        </div>
      </> : <button className="dock-btn" disabled={!props.calibration.canStart} onClick={() => {
        props.calibration?.start?.();
        api.current?.startCalibration();
        setCalibrating(true);
      }}>拖动校准</button>}
    </div>}
  </>;
}

export const highlightColors = { cross: '#ca8a04', edge: '#0d9488', corner: '#db2777' };
export const stickerCss = (face: Face) => new Color(cubePalette[face]).getStyle();
