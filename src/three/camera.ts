import * as THREE from "three";

export const FOV = 30; // a longer "lens" flattens perspective like product photography

export function directionFor(azimuthDeg: number, elevationDeg: number) {
  const az = THREE.MathUtils.degToRad(azimuthDeg);
  // keep away from exactly ±90 so lookAt has a stable up vector
  const el = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(elevationDeg, -89.9, 89.9));
  return new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
}

function corners(box: THREE.Box3) {
  const out: THREE.Vector3[] = [];
  for (const x of [box.min.x, box.max.x])
    for (const y of [box.min.y, box.max.y])
      for (const z of [box.min.z, box.max.z]) out.push(new THREE.Vector3(x, y, z));
  return out;
}

/**
 * Positions a camera so the whole bounding box fills the frame, leaving
 * `margin` (fraction of the frame, per side) empty. The view is centred on
 * the projected box, not just the box centre, so tall/wide parts stay centred.
 */
export function fitCamera(
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  box: THREE.Box3,
  azimuth: number,
  elevation: number,
  aspect: number,
  margin: number,
) {
  const dir = directionFor(azimuth, elevation);
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3()).length() || 1;
  const fill = Math.max(0.2, 1 - margin * 2);

  // Camera basis
  const look = new THREE.Matrix4().lookAt(dir, new THREE.Vector3(), new THREE.Vector3(0, 1, 0));
  const right = new THREE.Vector3().setFromMatrixColumn(look, 0);
  const up = new THREE.Vector3().setFromMatrixColumn(look, 1);
  const pts = corners(box).map((p) => p.sub(center));

  if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
    const cam = camera as THREE.OrthographicCamera;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of pts) {
      const x = p.dot(right), y = p.dot(up);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    let halfW = (maxX - minX) / 2 / fill;
    let halfH = (maxY - minY) / 2 / fill;
    if (halfW / halfH > aspect) halfH = halfW / aspect;
    else halfW = halfH * aspect;
    const target = center.clone().addScaledVector(right, cx).addScaledVector(up, cy);
    cam.left = -halfW; cam.right = halfW; cam.top = halfH; cam.bottom = -halfH;
    cam.near = 0.01 * size; cam.far = 100 * size;
    cam.position.copy(target).addScaledVector(dir, size * 4);
    cam.up.set(0, 1, 0);
    cam.lookAt(target);
    cam.updateProjectionMatrix();
    return target;
  }

  const cam = camera as THREE.PerspectiveCamera;
  cam.fov = FOV;
  cam.aspect = aspect;
  const tanV = Math.tan(THREE.MathUtils.degToRad(FOV / 2)) * fill;
  const tanH = tanV * aspect;
  // Two passes: fit, then re-centre on the projected extents and fit again.
  let target = center.clone();
  let dist = size;
  for (let pass = 0; pass < 2; pass++) {
    dist = 0;
    for (const p of pts) {
      const rel = p.clone().add(center).sub(target);
      const x = rel.dot(right), y = rel.dot(up), z = rel.dot(dir);
      dist = Math.max(dist, z + Math.abs(x) / tanH, z + Math.abs(y) / tanV);
    }
    // projected extents at this distance → shift target to centre them
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of pts) {
      const rel = p.clone().add(center).sub(target);
      const depth = dist - rel.dot(dir);
      const x = rel.dot(right) / depth, y = rel.dot(up) / depth;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    target = target.addScaledVector(right, ((minX + maxX) / 2) * dist).addScaledVector(up, ((minY + maxY) / 2) * dist);
  }
  // final distance for the re-centred target
  dist = 0;
  for (const p of pts) {
    const rel = p.clone().add(center).sub(target);
    const x = rel.dot(right), y = rel.dot(up), z = rel.dot(dir);
    dist = Math.max(dist, z + Math.abs(x) / tanH, z + Math.abs(y) / tanV);
  }
  cam.position.copy(target).addScaledVector(dir, dist);
  cam.near = Math.max(0.001, dist / 100);
  cam.far = dist * 20 + size * 10;
  cam.up.set(0, 1, 0);
  cam.lookAt(target);
  cam.updateProjectionMatrix();
  return target;
}

/** Azimuth/elevation (degrees) of a camera around a target. */
export function anglesOf(camera: THREE.Camera, target: THREE.Vector3) {
  const d = camera.position.clone().sub(target).normalize();
  return {
    azimuth: THREE.MathUtils.radToDeg(Math.atan2(d.x, d.z)),
    elevation: THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(d.y, -1, 1))),
  };
}
