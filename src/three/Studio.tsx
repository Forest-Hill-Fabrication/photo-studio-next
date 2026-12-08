import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Canvas, ThreeEvent, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { Reflector } from "three/examples/jsm/objects/Reflector.js";
import { poseOf, useStore } from "../store";
import { backgroundFill } from "../lib/imageExport";
import type { Lighting, StudioSettings } from "../types";
import { buildModelGroup, disposeGroup, writeColors } from "./build";
import { anglesOf, FOV } from "./camera";
import { applyColor, brushTriangles, floodTriangles } from "./paint";
import { studioApi } from "./capture";

/* ---------------------------------------------------------------- lighting */

const RIGS: Record<Lighting, { env: number; key: number; fill: number; rim: number; hemi: number }> = {
  soft: { env: 0.45, key: 1.5, fill: 0.35, rim: 0.7, hemi: 0.1 },
  bright: { env: 0.7, key: 1.2, fill: 0.6, rim: 0.4, hemi: 0.25 },
  dramatic: { env: 0.12, key: 2.6, fill: 0.05, rim: 2.2, hemi: 0 },
  flat: { env: 0, key: 0, fill: 0, rim: 0, hemi: 0 },
};

function Environment({ studio }: { studio: StudioSettings }) {
  const { gl, scene } = useThree();
  const env = useMemo(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const tex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    return tex;
  }, [gl]);
  useEffect(() => {
    scene.environment = studio.lighting === "flat" ? null : env;
    scene.environmentIntensity = RIGS[studio.lighting].env;
  }, [scene, env, studio.lighting]);
  useEffect(() => {
    gl.toneMapping =
      studio.toneMapping === "aces" ? THREE.ACESFilmicToneMapping : studio.toneMapping === "neutral" ? THREE.NeutralToneMapping : THREE.NoToneMapping;
    gl.toneMappingExposure = studio.exposure;
    gl.shadowMap.enabled = true;
    gl.shadowMap.type = THREE.PCFSoftShadowMap;
  }, [gl, studio.toneMapping, studio.exposure]);
  return null;
}

function LightRig({ studio, radius, center }: { studio: StudioSettings; radius: number; center: THREE.Vector3 }) {
  const rig = useRef<THREE.Group>(null!);
  const key = useRef<THREE.DirectionalLight>(null!);
  const { camera, controls } = useThree() as any;
  const r = RIGS[studio.lighting];
  useEffect(() => {
    studioApi.rig = rig.current;
    const k = key.current;
    k.target.position.copy(center);
    k.target.updateMatrixWorld();
    const cam = k.shadow.camera;
    cam.left = cam.bottom = -radius * 1.4;
    cam.right = cam.top = radius * 1.4;
    cam.near = radius * 0.1;
    cam.far = radius * 10;
    cam.updateProjectionMatrix();
    k.shadow.mapSize.set(2048, 2048);
    k.shadow.bias = -0.0004;
    k.shadow.normalBias = radius * 0.004;
  }, [radius, center]);
  useFrame(() => {
    if (!rig.current) return;
    if (studio.lightsFollowCamera && controls) {
      const { azimuth } = anglesOf(camera, controls.target);
      rig.current.rotation.y = THREE.MathUtils.degToRad(azimuth);
    } else if (!studio.lightsFollowCamera) rig.current.rotation.y = 0;
  });
  const d = radius * 4;
  return (
    <group ref={rig} position={[center.x, 0, center.z]}>
      <hemisphereLight args={["#ffffff", "#d8d8d8", r.hemi]} />
      {/* key: front-left, high */}
      <directionalLight
        ref={key}
        position={[-d * 0.6, d * 0.9, d * 0.8]}
        intensity={r.key}
        castShadow={studio.modelShadows && studio.lighting !== "flat"}
      />
      {/* fill: front-right, low */}
      <directionalLight position={[d * 0.9, d * 0.3, d * 0.6]} intensity={r.fill} />
      {/* rim: behind */}
      <directionalLight position={[d * 0.2, d * 0.7, -d]} intensity={r.rim} />
    </group>
  );
}

/* ------------------------------------------------------------------- floor */

function ReflectiveFloor({ size, color }: { size: number; color: string }) {
  const { reflector, overlay } = useMemo(() => {
    const geo = new THREE.PlaneGeometry(size, size);
    const reflector = new Reflector(geo, {
      textureWidth: 1536,
      textureHeight: 1536,
      color: 0xffffff,
      clipBias: 0.003,
    });
    reflector.rotation.x = -Math.PI / 2;
    // The mirror pass would show empty space as black; clear it to the
    // backdrop color instead so the floor blends into the background.
    const original = reflector.onBeforeRender.bind(reflector);
    const clear = new THREE.Color();
    reflector.onBeforeRender = (renderer, scene, camera, ...rest) => {
      const prevColor = renderer.getClearColor(new THREE.Color());
      const prevAlpha = renderer.getClearAlpha();
      renderer.setClearColor(clear.set(reflector.userData.backdrop ?? "#ffffff"), 1);
      original(renderer, scene, camera, ...rest);
      renderer.setClearColor(prevColor, prevAlpha);
    };
    // Backdrop-colored veil over the mirror: thin near the product, solid
    // further out, so the reflection fades away like on a glossy tabletop.
    const fade = document.createElement("canvas");
    fade.width = fade.height = 256;
    const fctx = fade.getContext("2d")!;
    const grad = fctx.createRadialGradient(128, 128, 0, 128, 128, 128);
    grad.addColorStop(0, "rgb(105,105,105)");
    grad.addColorStop(0.035, "rgb(120,120,120)");
    grad.addColorStop(0.09, "rgb(255,255,255)");
    grad.addColorStop(1, "rgb(255,255,255)");
    fctx.fillStyle = grad;
    fctx.fillRect(0, 0, 256, 256);
    const alphaMap = new THREE.CanvasTexture(fade);
    const overlay = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({ color, transparent: true, alphaMap, toneMapped: false, depthWrite: false }),
    );
    overlay.rotation.x = -Math.PI / 2;
    return { reflector, overlay };
  }, [size]);
  useEffect(() => {
    (overlay.material as THREE.MeshBasicMaterial).color.set(color);
    reflector.userData.backdrop = color;
  }, [overlay, reflector, color]);
  useEffect(
    () => () => {
      reflector.dispose();
      (overlay.material as THREE.Material).dispose();
    },
    [reflector, overlay],
  );
  // Below the contact-shadow camera so the shadow pass never renders it.
  return (
    <group position={[0, -size * 0.0004, 0]}>
      <primitive object={reflector} />
      <primitive object={overlay} position={[0, 0.0001 * size, 0]} />
    </group>
  );
}

/**
 * Soft shadow where the model meets the floor. Renders the model from below
 * into a small texture (darker where it is closer to the floor), blurs it,
 * and shows it on a transparent plane.
 */
const shadowDepthMaterial = new THREE.ShaderMaterial({
  uniforms: { height: { value: 10 } },
  vertexShader: `varying float vY; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vY = w.y; gl_Position = projectionMatrix * viewMatrix * w; }`,
  fragmentShader: `uniform float height; varying float vY; void main(){ float a = clamp(1.0 - vY / height, 0.0, 1.0); gl_FragColor = vec4(0.0, 0.0, 0.0, a * a); }`,
  side: THREE.DoubleSide,
});
const blurMaterial = new THREE.ShaderMaterial({
  uniforms: { map: { value: null }, dir: { value: new THREE.Vector2() } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
  fragmentShader: `uniform sampler2D map; uniform vec2 dir; varying vec2 vUv;
    void main(){
      float w[5]; w[0]=0.227027; w[1]=0.1945946; w[2]=0.1216216; w[3]=0.054054; w[4]=0.016216;
      float a = texture2D(map, vUv).a * w[0];
      for (int i = 1; i < 5; i++) {
        a += texture2D(map, vUv + dir * float(i)).a * w[i];
        a += texture2D(map, vUv - dir * float(i)).a * w[i];
      }
      gl_FragColor = vec4(0.0, 0.0, 0.0, a);
    }`,
  depthTest: false,
  depthWrite: false,
});

function ContactShadow({ size, height, softness, opacity, floorRef, version }: { size: number; height: number; softness: number; opacity: number; floorRef: React.RefObject<THREE.Group>; version: string }) {
  const { gl, scene, invalidate } = useThree();
  // The shadow only depends on the model's shape and pose, so it is redrawn
  // when those change, not on every frame.
  const pending = useRef(2);
  useEffect(() => {
    pending.current = 2;
    invalidate();
  }, [version, size, height, softness, invalidate]);
  const res = 512;
  const parts = useMemo(() => {
    const opts = { type: THREE.HalfFloatType, depthBuffer: true } as const;
    const a = new THREE.WebGLRenderTarget(res, res, opts);
    const b = new THREE.WebGLRenderTarget(res, res, { type: THREE.HalfFloatType });
    const cam = new THREE.OrthographicCamera();
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), blurMaterial);
    const quadScene = new THREE.Scene();
    quadScene.add(quad);
    const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    return { a, b, cam, quadScene, quadCam };
  }, []);
  useEffect(() => () => { parts.a.dispose(); parts.b.dispose(); }, [parts]);

  useFrame(() => {
    if (pending.current <= 0) return;
    pending.current--;
    if (pending.current > 0) invalidate();
    const { a, b, cam, quadScene, quadCam } = parts;
    const half = size / 2;
    cam.left = -half; cam.right = half; cam.top = half; cam.bottom = -half;
    cam.near = 0; cam.far = height;
    cam.position.set(0, -0.0001 * size, 0);
    cam.up.set(0, 0, -1);
    cam.lookAt(0, 1, 0);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();

    const floor = floorRef.current;
    const prev = { override: scene.overrideMaterial, bg: scene.background, env: scene.environment, floor: floor?.visible ?? true };
    const prevTarget = gl.getRenderTarget();
    const prevClear = gl.getClearColor(new THREE.Color());
    const prevAlpha = gl.getClearAlpha();
    const prevShadow = gl.shadowMap.autoUpdate;
    if (floor) floor.visible = false;
    scene.overrideMaterial = shadowDepthMaterial;
    scene.background = null;
    gl.shadowMap.autoUpdate = false;
    shadowDepthMaterial.uniforms.height.value = height;
    gl.setClearColor(0x000000, 0);
    gl.setRenderTarget(a);
    gl.clear();
    gl.render(scene, cam);

    // two blur passes (horizontal + vertical), spread grows with softness
    const spread = (0.6 + softness * 3.5) / res;
    for (let pass = 0; pass < 2; pass++) {
      blurMaterial.uniforms.map.value = a.texture;
      blurMaterial.uniforms.dir.value.set(spread, 0);
      gl.setRenderTarget(b);
      gl.clear();
      gl.render(quadScene, quadCam);
      blurMaterial.uniforms.map.value = b.texture;
      blurMaterial.uniforms.dir.value.set(0, spread);
      gl.setRenderTarget(a);
      gl.clear();
      gl.render(quadScene, quadCam);
    }

    gl.setRenderTarget(prevTarget);
    gl.setClearColor(prevClear, prevAlpha);
    gl.shadowMap.autoUpdate = prevShadow;
    scene.overrideMaterial = prev.override;
    scene.background = prev.bg;
    if (floor) floor.visible = prev.floor;
  });

  return (
    // Camera looks up from below, so the texture is mirrored on X.
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, size * 0.0002, 0]} scale={[-1, 1, 1]} renderOrder={1}>
      <planeGeometry args={[size, size]} />
      <meshBasicMaterial map={parts.a.texture} transparent opacity={opacity} depthWrite={false} toneMapped={false} />
    </mesh>
  );
}

function Floor({ studio, box }: { studio: StudioSettings; box: THREE.Box3 }) {
  const exp = useStore((s) => s.prefs.export);
  const pose = useStore((s) => poseOf(s.prefs, s.currentModel));
  const shapeVersion = `${pose.rx}${pose.ry}${pose.rz}${pose.spin}`;
  const floorRef = useRef<THREE.Group>(null!);
  const { camera } = useThree();
  const size = box.getSize(new THREE.Vector3());
  const footprint = Math.max(size.x, size.z, size.y * 0.6, 1);
  const fill = backgroundFill(exp);
  useEffect(() => {
    studioApi.floor = floorRef.current;
  });
  useFrame(() => {
    // hide the floor when looking from underneath
    if (floorRef.current && !studioApi.capturing) floorRef.current.visible = camera.position.y > 0;
  });
  if (studio.floor === "none") return <group ref={floorRef} />;
  return (
    <group ref={floorRef}>
      <ContactShadow
        size={footprint * 2.5}
        height={Math.max(size.y, footprint * 0.25) * (0.35 + studio.shadowSoftness * 0.65)}
        softness={studio.shadowSoftness}
        opacity={studio.shadowOpacity}
        floorRef={floorRef}
        version={`${box.min.toArray()}|${box.max.toArray()}|${useStore.getState().currentModel}|${shapeVersion}`}
      />
      {studio.floor === "reflection" && fill && <ReflectiveFloor size={footprint * 40} color={fill} />}
    </group>
  );
}

/* ------------------------------------------------------------------- model */

function ModelNode({ onBox }: { onBox: (b: THREE.Box3) => void }) {
  const model = useStore((s) => s.model);
  const sceneObject = useStore((s) => s.sceneObject);
  const current = useStore((s) => s.currentModel);
  const studio = useStore((s) => s.prefs.studio);
  const pose = useStore((s) => poseOf(s.prefs, s.currentModel));
  const outer = useRef<THREE.Group>(null!);
  const spin = useRef<THREE.Group>(null!);

  const group = useMemo(() => {
    if (model) return buildModelGroup(model, studio.finish, studio.lighting);
    if (sceneObject) {
      sceneObject.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) o.castShadow = o.receiveShadow = true;
      });
      return sceneObject;
    }
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, sceneObject, studio.finish, studio.lighting]);

  useEffect(() => {
    studioApi.modelGroup = group;
    return () => {
      if (group && group !== sceneObject) disposeGroup(group);
    };
  }, [group, sceneObject]);

  const zUp = model ? model.zUp : false;

  useEffect(() => {
    if (!group) return;
    let raf = 0;
    // The new mesh is attached to the scene on the next frame; measure then.
    const measure = () => {
      const o = outer.current;
      let attached = false;
      for (let p = group.parent; p; p = p.parent) if (p === o) attached = true;
      if (!o || !attached) {
        raf = requestAnimationFrame(measure);
        return;
      }
      o.position.set(0, 0, 0);
      o.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(spin.current, true);
      if (box.isEmpty()) return;
      const c = box.getCenter(new THREE.Vector3());
      o.position.set(-c.x, -box.min.y, -c.z);
      o.updateMatrixWorld(true);
      const placed = new THREE.Box3().setFromObject(o, true);
      studioApi.box = placed;
      onBox(placed);
      useStore.setState({ readyPath: current });
    };
    measure();
    return () => cancelAnimationFrame(raf);
  }, [group, pose.rx, pose.ry, pose.rz, pose.spin, zUp, current, onBox]);

  if (!group) return null;
  const q = Math.PI / 2;
  return (
    <group ref={outer}>
      <group ref={spin} rotation={[0, THREE.MathUtils.degToRad(pose.spin), 0]}>
        <group rotation={[pose.rx * q, pose.ry * q, pose.rz * q]}>
          <group rotation={[zUp ? -q : 0, 0, 0]}>
            <PaintTarget object={group} />
          </group>
        </group>
      </group>
    </group>
  );
}

/** Paint interaction: left-drag paints, right-drag orbits while in paint mode. */
function PaintTarget({ object }: { object: THREE.Object3D }) {
  const tool = useStore((s) => s.tool);
  const stroke = useRef<Map<string, { part: number; prev: Map<number, number> }> | null>(null);
  const cursor = useRef<THREE.Mesh>(null!);

  const paintAt = (e: ThreeEvent<PointerEvent>) => {
    const st = useStore.getState();
    const model = st.model;
    const mesh = e.object as THREE.Mesh;
    if (!model || mesh.userData.partIndex === undefined || e.faceIndex == null) return;
    const partIndex = mesh.userData.partIndex as number;
    const part = model.parts[partIndex];
    let tris: number[];
    if (st.paintMode === "brush") {
      const box = studioApi.box ?? new THREE.Box3().setFromObject(object);
      const radius = (box.getSize(new THREE.Vector3()).length() * st.brushSize) / 100;
      const local = mesh.worldToLocal(e.point.clone());
      const scale = mesh.getWorldScale(new THREE.Vector3()).x || 1;
      tris = brushTriangles(part, local, radius / scale);
      if (!tris.includes(e.faceIndex)) tris.push(e.faceIndex);
    } else if (st.paintMode === "part") {
      tris = Array.from({ length: part.triColors.length }, (_, i) => i);
    } else {
      tris = floodTriangles(part, e.faceIndex, st.angleLimit, st.paintMode);
    }
    const { tris: changed, prev } = applyColor(model, partIndex, tris, st.paintColor);
    if (changed.length === 0) return;
    writeColors(mesh.geometry, part, model.palette, changed);
    studioApi.invalidate();
    const key = String(partIndex);
    if (stroke.current) {
      let rec = stroke.current.get(key);
      if (!rec) stroke.current.set(key, (rec = { part: partIndex, prev: new Map() }));
      changed.forEach((t, i) => {
        if (!rec!.prev.has(t)) rec!.prev.set(t, prev[i]);
      });
    }
  };

  const endStroke = () => {
    if (!stroke.current) return;
    const edits = [...stroke.current.values()].filter((r) => r.prev.size > 0);
    stroke.current = null;
    if (edits.length === 0) return;
    const st = useStore.getState();
    const newEdits = edits.map((r) => ({
      part: r.part,
      tris: Uint32Array.from(r.prev.keys()),
      prev: Uint16Array.from(r.prev.values()),
    }));
    useStore.setState({
      undo: [...st.undo, newEdits].slice(-100),
      redo: [],
      dirty: true,
      paintVersion: st.paintVersion + 1,
    });
  };

  useEffect(() => {
    window.addEventListener("pointerup", endStroke);
    return () => window.removeEventListener("pointerup", endStroke);
  });

  const active = tool === "paint" && useStore.getState().model !== null;
  return (
    <>
      <primitive
        key={object.uuid}
        object={object}
        onPointerDown={(e: ThreeEvent<PointerEvent>) => {
          if (!active || e.button !== 0) return;
          e.stopPropagation();
          stroke.current = new Map();
          paintAt(e);
        }}
        onPointerMove={(e: ThreeEvent<PointerEvent>) => {
          if (!active) return;
          e.stopPropagation();
          if (cursor.current) {
            cursor.current.visible = useStore.getState().paintMode === "brush";
            cursor.current.position.copy(e.point);
            const box = studioApi.box;
            const r = box ? (box.getSize(new THREE.Vector3()).length() * useStore.getState().brushSize) / 100 : 1;
            cursor.current.scale.setScalar(r);
            studioApi.invalidate();
          }
          if (stroke.current && e.buttons & 1 && useStore.getState().paintMode === "brush") paintAt(e);
        }}
        onPointerOut={() => cursor.current && (cursor.current.visible = false)}
      />
      {active && (
        <mesh ref={cursor} layers={1} visible={false} raycast={() => null}>
          <sphereGeometry args={[1, 24, 16]} />
          <meshBasicMaterial color="#ffffff" wireframe transparent opacity={0.35} depthTest={false} />
        </mesh>
      )}
    </>
  );
}

/* ---------------------------------------------------------------- controls */

function CameraRig({ box }: { box: THREE.Box3 | null }) {
  const { camera, gl, scene, invalidate } = useThree();
  const controls = useThree((s) => s.controls) as any;
  useEffect(() => {
    studioApi.invalidate = invalidate;
  }, [invalidate]);
  const tool = useStore((s) => s.tool);
  const fitToken = useStore((s) => s.fitToken);
  useEffect(() => {
    camera.layers.enable(1);
    studioApi.gl = gl;
    studioApi.scene = scene;
    studioApi.viewCamera = camera as THREE.PerspectiveCamera;
  }, [camera, gl, scene]);
  useEffect(() => {
    studioApi.controls = controls;
  }, [controls]);
  useEffect(() => {
    if (!box || box.isEmpty() || !controls) return;
    const c = box.getCenter(new THREE.Vector3());
    const r = box.getSize(new THREE.Vector3()).length() / 2;
    const dist = r / Math.sin(THREE.MathUtils.degToRad(FOV / 2)) * 1.1;
    const cam = camera as THREE.PerspectiveCamera;
    const dir = new THREE.Vector3(0.55, 0.38, 0.75).normalize();
    cam.position.copy(c).addScaledVector(dir, dist);
    cam.near = dist / 100;
    cam.far = dist * 50;
    cam.updateProjectionMatrix();
    controls.target.copy(c);
    controls.minDistance = r * 0.3;
    controls.maxDistance = dist * 6;
    controls.update();
  }, [box, controls, camera, fitToken]);
  return (
    <OrbitControls
      makeDefault
      enableDamping
      dampingFactor={0.12}
      mouseButtons={
        tool === "paint"
          ? { LEFT: undefined as any, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE }
          : { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN }
      }
    />
  );
}

/* ------------------------------------------------------------------ studio */

export function Studio() {
  const studio = useStore((s) => s.prefs.studio);
  const exp = useStore((s) => s.prefs.export);
  const boxRef = useRef<THREE.Box3 | null>(null);
  const [box, setBox] = useBoxState();
  boxRef.current = box;
  const fill = backgroundFill(exp);
  const radius = box ? Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1) : 50;
  const center = box ? box.getCenter(new THREE.Vector3()) : new THREE.Vector3();

  return (
    <div className={"viewport" + (fill ? "" : " checker")} style={fill ? { background: fill } : undefined}>
      <Canvas
        frameloop="demand"
        shadows
        camera={{ fov: FOV, position: [150, 100, 200], near: 0.1, far: 10000 }}
        gl={{ antialias: true, alpha: true, preserveDrawingBuffer: true }}
        dpr={[1, 2]}
        onCreated={({ gl }) => gl.setClearColor(0x000000, 0)}
      >
        <Environment studio={studio} />
        <LightRig studio={studio} radius={radius} center={center} />
        <ModelNode onBox={setBox} />
        {box && <Floor studio={studio} box={box} />}
        <CameraRig box={box} />
      </Canvas>
    </div>
  );
}

function useBoxState(): [THREE.Box3 | null, (b: THREE.Box3) => void] {
  const [box, setBox] = useState<THREE.Box3 | null>(null);
  const set = useCallback((b: THREE.Box3) => {
    setBox((prev) => (prev && prev.equals(b) ? prev : b.clone()));
  }, []);
  return [box, set];
}
