import * as THREE from "https://esm.sh/three@0.161.0";
import { OrbitControls } from "https://esm.sh/three@0.161.0/examples/jsm/controls/OrbitControls.js";

const vertex = `
attribute float damage;
varying vec3 world, face;
varying vec2 tex;
varying float indexValue;
void main() {
  vec4 pos = instanceMatrix * vec4(position, 1.0);
  world = pos.xyz;
  tex = uv;
  face = normalize(mat3(instanceMatrix) * normal);
  indexValue = damage;
  gl_Position = projectionMatrix * modelViewMatrix * pos;
}`;
const fragment = `
uniform vec4 clip;
uniform bool ghost, field, inspection, flashlight;
uniform vec3 lampPosition, lampDirection;
varying vec3 world, face;
varying vec2 tex;
varying float indexValue;
float hash(vec2 p) { return fract(sin(dot(p, vec2(113.7, 317.9))) * 43758.5453); }
void main() {
  if (dot(vec4(world, 1.0), clip) < 0.0) discard;
  vec3 color = vec3(0.47, 0.64, 0.71);
  if (ghost) {
    if (hash(floor(gl_FragCoord.xy)) > 0.19) discard;
    gl_FragColor = vec4(0.33, 0.83, 0.94, 1.0);
    return;
  }
  float d = indexValue;
  if (field && d > 0.0) {
    vec3 low = vec3(0.32, 0.20, 0.58), mid = vec3(0.13, 0.67, 0.59), high = vec3(0.97, 0.87, 0.27);
    color = d < 0.52 ? mix(low, mid, d / 0.52) : mix(mid, high, (d - 0.52) / 0.48);
    vec2 tile = tex * (4.0 + 9.0 * d);
    float line = abs(fract(tile.x + 0.48 * sin(2.9 * tile.y + floor(tile.x))) - 0.5);
    if (line < 0.015 + 0.09 * d && hash(floor(tile)) < d) color *= 0.14;
  }
  float light = 0.62 + 0.38 * abs(dot(face, normalize(vec3(0.51, 0.82, 0.26))));
  if (inspection) {
    vec3 ray = world - lampPosition;
    float beam = smoothstep(0.86, 0.97, dot(normalize(ray), lampDirection));
    light *= 0.46 + (flashlight ? 0.66 * beam / max(1.0, length(ray) * 0.18) : 0.0);
  }
  gl_FragColor = vec4(color * light, 1.0);
}`;

export function sampleAt(samples, time, interpolate = false) {
  let lo = 0, hi = samples.length - 1;
  while (lo < hi) {
    const middle = Math.ceil((lo + hi) / 2);
    if (samples[middle].time <= time + 1e-8) lo = middle;
    else hi = middle - 1;
  }
  const start = samples[lo], end = samples[lo + 1];
  if (!interpolate || !end || time <= start.time) return start;
  const amount = (time - start.time) / (end.time - start.time);
  return {
    time, damage: start.damage,
    u: start.u.map((value, i) => value + (end.u[i] - value) * amount),
    ag: start.ag + (end.ag - start.ag) * amount,
  };
}

export class SequenceView {
  constructor(canvas, model, onPick) {
    this.model = model;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(47, 1, 0.05, 260);
    const height = model.stories.reduce((h, story) => h + story.height, 0);
    const distance = Math.max(height, model.width, model.depth);
    this.lodDistance = distance * 0.9;
    this.camera.position.set(distance * 0.95, distance * 0.78, distance * 1.14);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
    this.renderer.setClearColor(0x101923);
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(0, height * 0.42, 0);
    this.controls.update();
    this.stereo = new THREE.StereoCamera();
    this.camera.focus = 10;
    this.mode = "orbit";
    this.clip = new THREE.Vector4(0, 0, 0, 1);
    this.field = true;
    this.scale = 12;
    this.current = { u: Array(model.stories.length * 3).fill(0) };
    this.frameMetrics = [];
    this.keys = new Set();
    this.levels = [0];
    this.descriptors = [];
    for (const [floor, story] of model.stories.entries()) {
      this.levels.push(this.levels.at(-1) + story.height);
      for (const [index, member] of story.members.entries()) {
        this.descriptors.push({ ...member, floor, index, vertical: true });
      }
      if (story.beams) this.descriptors.push(...story.beams.map(beam => ({ ...beam, floor, kind: "Beam" })));
      else {
        for (const x of model.gridX) this.descriptors.push({ floor, x, y: 0, width: 0.24, depth: model.depth, kind: "Beam" });
        for (const y of model.gridY) this.descriptors.push({ floor, x: 0, y, width: model.width, depth: 0.24, kind: "Beam" });
      }
      this.descriptors.push({ floor, x: 0, y: 0, width: model.width, depth: model.depth, kind: "Slab" });
    }
    this.solids = this.makeInstances(this.descriptors.length, false);
    this.ghosts = this.makeInstances(30 * this.descriptors.length, true);
    this.cap = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
    this.scene.add(this.cap);
    this.stand = new THREE.GridHelper(Math.max(model.width, model.depth) * 3, 16, 0x415467, 0x273845);
    this.scene.add(this.stand);
    this.object = new THREE.Object3D();
    this.flashlight = true;
    this.walkFloor = 0;
    this.onPick = onPick;
    this.events = new AbortController();
    const on = (target, name, handler) => target.addEventListener(name, handler, { signal: this.events.signal });
    this.ray = new THREE.Raycaster();
    on(canvas, "click", event => {
      if (this.mode === "inspection" && document.pointerLockElement !== canvas && !this.gyro
        && canvas.requestPointerLock && !matchMedia("(pointer: coarse)").matches) {
        try { canvas.requestPointerLock()?.catch?.(() => {}); } catch { /* Drag remains available. */ }
        return;
      }
      if (this.mode === "inspection" || this.mode === "orbit") this.pick(event);
    });
    on(canvas, "pointerdown", event => { if (this.mode === "inspection") this.drag = [event.clientX, event.clientY]; });
    on(window, "pointerup", () => { this.drag = null; });
    on(window, "blur", () => this.keys.clear());
    on(window, "keydown", event => {
      if (event.target.matches?.("input, select, textarea, button") && document.pointerLockElement !== canvas) return;
      this.keys.add(event.code);
      if (this.mode === "inspection" && event.code === "KeyF") this.flashlight = !this.flashlight;
    });
    on(window, "keyup", event => this.keys.delete(event.code));
    on(window, "pointermove", event => {
      if (this.mode !== "inspection" || this.gyro) return;
      const locked = document.pointerLockElement === canvas;
      if (locked || this.drag) {
        const dx = locked ? event.movementX : event.clientX - this.drag[0];
        const dy = locked ? event.movementY : event.clientY - this.drag[1];
        if (!locked) this.drag = [event.clientX, event.clientY];
        this.camera.rotation.y -= dx * 0.002;
        this.camera.rotation.x = THREE.MathUtils.clamp(this.camera.rotation.x - dy * 0.002, -1.53, 1.53);
      }
    });
    this.render = this.render.bind(this);
    this.frame = requestAnimationFrame(this.render);
  }

  makeInstances(count, ghost) {
    const geometry = new THREE.BoxGeometry();
    geometry.setAttribute("damage", new THREE.InstancedBufferAttribute(new Float32Array(count), 1).setUsage(THREE.DynamicDrawUsage));
    const material = new THREE.ShaderMaterial({
      vertexShader: vertex, fragmentShader: fragment,
      uniforms: { clip: { value: this.clip }, ghost: { value: ghost }, field: { value: true },
        inspection: { value: false }, flashlight: { value: false }, lampPosition: { value: new THREE.Vector3() },
        lampDirection: { value: new THREE.Vector3() } },
    });
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    mesh.count = 0;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    return mesh;
  }

  point(x, y, level, u, target) {
    const index = (level - 1) * 3;
    const theta = (u[index + 2] || 0) * this.scale * (level > 0 ? 1 : 0);
    const c = Math.cos(theta), s = Math.sin(theta);
    return target.set(c * x + s * y + (u[index] || 0) * this.scale,
      this.levels[level], c * y - s * x + (u[index + 1] || 0) * this.scale);
  }

  update(sample, ensemble = []) {
    this.current = sample;
    this.ensemble = ensemble;
    this.simplified = this.shouldSimplify();
    this.fill(this.solids, [sample], false);
    this.fill(this.ghosts, ensemble.slice(0, 30), true);
    this.updateCaps();
  }

  fill(mesh, samples, ghost) {
    this.objects = ghost ? this.objects : [];
    const damage = mesh.geometry.getAttribute("damage");
    const bottom = new THREE.Vector3(), top = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    const tangent = new THREE.Vector3(), rotation = new THREE.Quaternion();
    let next = 0;
    for (const sample of samples) for (const item of this.descriptors) {
      if (this.mode === "plan" && item.floor !== this.walkFloor) continue;
      if (ghost && (!item.vertical || item.kind === "Shear wall")) continue;
      if (this.simplified && (item.kind === "Beam" || (item.kind === "Slab" && item.floor % 2))) continue;
      const { floor, x, y } = item;
      const stub = item.kind === "Slab" ? 0.12 : item.height || 0.29;
      this.point(x, y, floor + 1, sample.u, top);
      if (item.vertical) {
        this.point(x, y, floor, sample.u, bottom);
        tangent.copy(top).sub(bottom);
        rotation.setFromAxisAngle(up, item.angle || 0);
        this.object.quaternion.setFromUnitVectors(up, tangent.clone().normalize()).multiply(rotation);
        this.object.position.copy(top).lerp(bottom, 0.5);
        this.object.scale.set(item.width * (ghost ? 0.39 : 1), tangent.length(), item.depth * (ghost ? 0.39 : 1));
      } else {
        this.object.position.copy(top);
        this.object.position.y -= stub * 0.53;
        this.object.rotation.set(0, (item.angle || 0) + sample.u[floor * 3 + 2] * this.scale, 0);
        this.object.scale.set(item.width, stub, item.depth);
      }
      this.object.updateMatrix();
      mesh.setMatrixAt(next, this.object.matrix);
      const values = sample.damage?.[floor];
      const severity = item.vertical ? values?.[item.index] || 0 : 0;
      damage.setX(next, severity);
      if (!ghost) this.objects.push({ ...item, severity });
      next++;
    }
    mesh.count = next;
    mesh.instanceMatrix.needsUpdate = true;
    damage.needsUpdate = true;
  }

  updateCaps() {
    const positions = [];
    const colors = [];
    const normal = new THREE.Vector3(this.clip.x, this.clip.y, this.clip.z);
    if (normal.lengthSq() > 0) {
      const matrix = new THREE.Matrix4();
      const u = new THREE.Vector3().crossVectors(normal, Math.abs(normal.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize();
      const v = new THREE.Vector3().crossVectors(normal, u);
      for (let instance = 0; instance < this.solids.count; instance++) {
        this.solids.getMatrixAt(instance, matrix);
        const corners = Array.from({ length: 8 }, (_, i) => new THREE.Vector3((i & 1) - 0.5, ((i >> 1) & 1) - 0.5, ((i >> 2) & 1) - 0.5).applyMatrix4(matrix));
        const distances = corners.map(point => normal.dot(point) + this.clip.w);
        const hits = [];
        for (let i = 0; i < 8; i++) for (const bit of [1, 2, 4]) {
          const j = i ^ bit;
          if (j > i && (distances[i] < 0) !== (distances[j] < 0)) {
            hits.push(corners[i].clone().lerp(corners[j], distances[i] / (distances[i] - distances[j])));
          }
        }
        if (hits.length < 3) continue;
        const damage = this.solids.geometry.getAttribute("damage").getX(instance);
        const color = new THREE.Color(this.field ? 0x789fb2 : 0xffcc70);
        if (this.field && damage > 0) {
          color.set(damage < 0.52 ? 0x523394 : 0x21ab96)
            .lerp(new THREE.Color(damage < 0.52 ? 0x21ab96 : 0xf7de45), damage < 0.52 ? damage / 0.52 : (damage - 0.52) / 0.48);
        }
        const centre = hits.reduce((sum, point) => sum.add(point), new THREE.Vector3()).divideScalar(hits.length);
        const angle = point => Math.atan2(v.dot(point.clone().sub(centre)), u.dot(point.clone().sub(centre)));
        hits.sort((a, b) => angle(a) - angle(b));
        for (let i = 1; i < hits.length - 1; i++) for (const point of [hits[0], hits[i], hits[i + 1]]) {
          positions.push(point.x, point.y, point.z);
          colors.push(color.r, color.g, color.b);
        }
      }
    }
    this.cap.geometry.dispose();
    this.cap.geometry = new THREE.BufferGeometry();
    this.cap.geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    this.cap.geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    this.cap.visible = positions.length > 0;
  }

  section(mode, offset, angle, tilt = 0) {
    if (mode === "none") this.clip.set(0, 0, 0, 1);
    else if (mode === "floor") this.clip.set(0, -1, 0, offset);
    else if (mode === "x") this.clip.set(1, 0, 0, -offset);
    else if (mode === "z") this.clip.set(0, 0, 1, -offset);
    else this.clip.set(Math.cos(angle) * Math.cos(tilt), Math.sin(tilt), Math.sin(angle) * Math.cos(tilt), -offset);
    this.updateCaps();
  }

  setMode(mode, floor) {
    if (this.mode === "inspection" && mode !== "inspection") document.exitPointerLock?.();
    if (mode === "inspection" && this.mode !== "inspection") {
      this.savedPose = [this.camera.position.clone(), this.camera.quaternion.clone()];
      this.camera.rotation.order = "YXZ";
      this.camera.position.set(0, this.levels[floor] + 1.55, 0);
      this.camera.rotation.set(0, 0, 0);
    } else if (this.mode === "inspection" && mode !== "inspection" && this.savedPose) {
      this.camera.position.copy(this.savedPose[0]);
      this.camera.quaternion.copy(this.savedPose[1]);
    } else if (mode === "inspection") this.camera.position.y = this.levels[floor] + 1.55;
    this.mode = mode;
    this.walkFloor = floor;
    this.controls.enabled = mode !== "inspection" && mode !== "plan" && !this.gyro;
    this.update(this.current, this.ensemble);
  }

  async enableGyro() {
    const orientation = window.DeviceOrientationEvent;
    if (!orientation) return false;
    if (typeof orientation.requestPermission === "function" && await orientation.requestPermission() !== "granted") return false;
    if (this.events.signal.aborted) return false;
    this.gyro = true;
    this.controls.enabled = false;
    if (this.gyroListener) return true;
    const angles = new THREE.Euler(), vertical = new THREE.Vector3(0, 0, 1);
    const flat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
    const correction = new THREE.Quaternion();
    this.gyroListener = event => {
      if (!this.gyro || event.alpha == null || event.beta == null || event.gamma == null) return;
      const rad = THREE.MathUtils.degToRad;
      angles.set(rad(event.beta), rad(event.alpha), -rad(event.gamma), "YXZ");
      correction.setFromAxisAngle(vertical, -rad(screen.orientation?.angle || window.orientation || 0));
      this.camera.quaternion.setFromEuler(angles).multiply(flat).multiply(correction);
    };
    window.addEventListener("deviceorientation", this.gyroListener, { signal: this.events.signal });
    return true;
  }

  pick(event) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = document.pointerLockElement ? new THREE.Vector2() : new THREE.Vector2(
      2 * (event.clientX - rect.left) / rect.width - 1, 1 - 2 * (event.clientY - rect.top) / rect.height);
    this.ray.setFromCamera(ndc, this.camera);
    this.solids.computeBoundingSphere();
    const hit = this.ray.intersectObject(this.solids).find(({ point }) => point.x * this.clip.x
      + point.y * this.clip.y + point.z * this.clip.z + this.clip.w >= -1e-5);
    if (hit) this.onPick(this.objects[hit.instanceId]);
  }

  shouldSimplify() {
    return !!this.lod && this.mode !== "plan" && this.mode !== "inspection"
      && this.camera.position.distanceTo(this.controls.target) >= this.lodDistance;
  }

  render(now) {
    const canvas = this.renderer.domElement;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!(w && h)) { this.frame = requestAnimationFrame(this.render); return; }
    const dt = this.lastFrame ? now - this.lastFrame : 16;
    this.lastFrame = now;
    if (w !== this.width || h !== this.height) {
      this.width = w; this.height = h;
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    }
    if (this.mode === "inspection") {
      const forward = Number(this.keys.has("KeyW")) - Number(this.keys.has("KeyS"));
      const right = Number(this.keys.has("KeyD")) - Number(this.keys.has("KeyA"));
      const speed = Math.min(dt, 50) * 0.003;
      this.camera.translateX(right * speed);
      this.camera.position.x -= Math.sin(this.camera.rotation.y) * forward * speed;
      this.camera.position.z -= Math.cos(this.camera.rotation.y) * forward * speed;
      this.camera.position.x = THREE.MathUtils.clamp(this.camera.position.x, -this.model.width * 0.7, this.model.width * 0.7);
      this.camera.position.z = THREE.MathUtils.clamp(this.camera.position.z, -this.model.depth * 0.7, this.model.depth * 0.7);
      this.camera.position.y = this.levels[this.walkFloor] + 1.55;
    }
    this.solids.material.uniforms.field.value = this.field;
    if (this.simplified !== this.shouldSimplify()) this.update(this.current, this.ensemble);
    this.solids.material.uniforms.inspection.value = this.mode === "inspection";
    this.solids.material.uniforms.flashlight.value = this.flashlight;
    this.solids.material.uniforms.lampPosition.value.copy(this.camera.position);
    this.camera.getWorldDirection(this.solids.material.uniforms.lampDirection.value);
    const position = this.camera.position.clone();
    if (this.shake && this.mode !== "plan") {
      this.camera.position.x += (this.current.ag || 0) * 0.025;
      this.camera.position.y += (this.current.ag || 0) * 0.012;
    }
    this.renderer.info.autoReset = false;
    this.renderer.info.reset();
    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, w, h);
    if (this.mode === "plan") {
      const plane = new THREE.OrthographicCamera(-this.model.width * w / h, this.model.width * w / h, this.model.depth, -this.model.depth, 0.1, 300);
      plane.position.set(0, this.levels[this.walkFloor + 1] + 20, 0);
      plane.up.set(0, 0, -1);
      plane.lookAt(0, 0, 0);
      this.renderer.render(this.scene, plane);
    } else if (this.mode === "compare" && this.comparison) {
      this.renderComparison(w, h);
    } else if (this.mode === "stereo" || this.mode === "anaglyph") {
      this.renderStereo(w, h);
    } else this.renderer.render(this.scene, this.camera);
    this.camera.position.copy(position);
    const { render, memory } = this.renderer.info;
    this.frameMetrics.push({ ms: dt, calls: render.calls, triangles: render.triangles,
      geometries: memory.geometries, textures: memory.textures });
    if (this.frameMetrics.length > 600) this.frameMetrics.shift();
    this.frameCount = (this.frameCount ?? 0) + 1;
    if (this.frameCount % 20 === 0) this.onMetrics?.(render, memory, dt);
    this.frame = requestAnimationFrame(this.render);
  }

  renderComparison(w, h) {
    const size = Math.floor(w / 3);
    const before = this.current;
    this.renderer.setScissorTest(true);
    for (const [i, sample] of this.comparison.entries()) {
      this.fill(this.solids, [sample], false);
      this.updateCaps();
      this.renderer.setViewport(size * i, 0, size, h);
      this.renderer.setScissor(size * i, 0, size, h);
      this.camera.aspect = size / h;
      this.camera.updateProjectionMatrix();
      this.renderer.render(this.scene, this.camera);
    }
    this.fill(this.solids, [before], false);
    this.updateCaps();
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  renderStereo(w, h) {
    this.stereo.eyeSep = this.ipd ?? 0.064;
    this.stereo.aspect = this.mode === "stereo" ? 0.5 : 1;
    this.camera.updateMatrixWorld();
    this.stereo.update(this.camera);
    if (this.mode === "anaglyph" || this.barrel > 0) {
      if (!this.anaglyph) {
        this.anaglyph = makeAnaglyph();
      }
      const { left, right, scene, camera, material } = this.anaglyph;
      const split = this.mode === "stereo";
      const eyeWidth = split ? Math.floor(w / 2) : w;
      if (left.width !== eyeWidth || left.height !== h) { left.setSize(eyeWidth, h); right.setSize(eyeWidth, h); }
      material.uniforms.split.value = split;
      material.uniforms.barrel.value = this.barrel || 0;
      this.renderer.setRenderTarget(left);
      this.renderer.render(this.scene, this.stereo.cameraL);
      this.renderer.setRenderTarget(right);
      this.renderer.render(this.scene, this.stereo.cameraR);
      this.renderer.setRenderTarget(null);
      this.renderer.render(scene, camera);
      return;
    }
    this.renderer.setScissorTest(true);
    const half = Math.floor(w / 2);
    for (const [index, camera] of [this.stereo.cameraL, this.stereo.cameraR].entries()) {
      this.renderer.setViewport(half * index, 0, half, h);
      this.renderer.setScissor(half * index, 0, half, h);
      this.renderer.render(this.scene, camera);
    }
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    this.events.abort();
    if (document.pointerLockElement === this.renderer.domElement) document.exitPointerLock?.();
    this.controls.dispose();
    this.scene.traverse(object => { object.geometry?.dispose(); object.material?.dispose(); });
    this.anaglyph?.left.dispose();
    this.anaglyph?.right.dispose();
    this.anaglyph?.scene.traverse(object => { object.geometry?.dispose(); object.material?.dispose(); });
    this.renderer.dispose();
  }

  estimatedGraphicsBytes() {
    let total = 0;
    this.scene.traverse(object => {
      total += object.instanceMatrix?.array.byteLength || 0;
      if (object.geometry) {
        total += object.geometry.index?.array.byteLength || 0;
        for (const attr of Object.values(object.geometry.attributes)) total += attr.array.byteLength;
      }
    });
    if (this.anaglyph) total += 2 * this.anaglyph.left.width * this.anaglyph.left.height * 8;
    return total;
  }
}

function makeAnaglyph() {
  const left = new THREE.WebGLRenderTarget(1, 1), right = new THREE.WebGLRenderTarget(1, 1);
  const material = new THREE.ShaderMaterial({
    uniforms: { left: { value: left.texture }, right: { value: right.texture }, split: { value: false }, barrel: { value: 0 } },
    vertexShader: "varying vec2 p; void main(){ p=uv; gl_Position=vec4(position.xy,0.0,1.0); }",
    fragmentShader: `
      varying vec2 p; uniform sampler2D left,right; uniform bool split; uniform float barrel;
      void main(){
        if (split) {
          vec2 q = vec2(fract(p.x * 2.0), p.y) * 2.0 - 1.0;
          q = q * (1.0 + barrel * dot(q,q)) * 0.5 + 0.5;
          if (min(q.x,q.y) < 0.0 || max(q.x,q.y) > 1.0) { gl_FragColor=vec4(0,0,0,1); return; }
          gl_FragColor = p.x < 0.5 ? texture2D(left,q) : texture2D(right,q);
          return;
        }
        vec3 l = texture2D(left,p).rgb;
        vec3 r = texture2D(right,p).rgb;
        gl_FragColor=vec4(dot(l,vec3(.30,.59,.11)),r.g,r.b,1.0);
      }`,
  });
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material));
  return { left, right, scene, material, camera: new THREE.Camera() };
}
