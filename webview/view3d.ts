// three.js view: renderer, cameras, trackball controls, lights, axes triad and picking.

import * as THREE from "three";
import { TrackballControls } from "three/examples/jsm/controls/TrackballControls.js";

THREE.ColorManagement.enabled = false;

export type ViewDir = "+X" | "-X" | "+Y" | "-Y" | "+Z" | "-Z" | "iso";

export class View3D {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly root = new THREE.Group();
  private perspective = new THREE.PerspectiveCamera(30, 1, 0.01, 1000);
  private ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 1000);
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera = this.perspective;
  private controls: TrackballControls;
  // three.js lights carry a 1/π in the Lambert term: these intensities make a face that looks at the camera
  // show (almost) its true color-map color, and faces at an angle darker.
  private headlight = new THREE.DirectionalLight(0xffffff, 0.5 * Math.PI);
  private ambient = new THREE.AmbientLight(0xffffff, 0.55 * Math.PI);
  private triadScene = new THREE.Scene();
  private triadCamera = new THREE.OrthographicCamera(-1.6, 1.6, 1.6, -1.6, 0.1, 10);
  private dirty = true;
  private center = new THREE.Vector3();
  private radius = 1;
  onAfterRender: (() => void) | null = null;
  onBeforeRender: ((camera: THREE.Camera) => void) | null = null;
  /** Multiplier for zooming with the wheel, a two-finger trackpad scroll or a pinch (setting cfdViewer.zoomSpeed). */
  zoomSpeed = 1;
  /** Direction from the target to the camera for the "iso" view of 3D data. */
  readonly isoDir = new THREE.Vector3(0.55, -1, 0.65).normalize();

  constructor(private readonly container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: false });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.setPixelRatio(window.devicePixelRatio || 1);
    this.renderer.localClippingEnabled = true;
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.domElement.classList.add("gl");
    container.appendChild(this.renderer.domElement);
    this.scene.add(this.root, this.ambient, this.perspective, this.ortho);
    this.perspective.add(this.headlight);
    this.headlight.position.set(0.15, 0.2, 1);
    this.controls = this.makeControls();
    // Wheel and trackpad zoom are handled here, not by TrackballControls, which turns a pixel of scrolling into only
    // 0.03 % of zoom, so that a two-finger swipe on a trackpad barely moves the view. The listener runs in the capture
    // phase on the container, so the controls (listening on the canvas) never get the event.
    container.addEventListener("wheel", (e) => this.onWheel(e), { capture: true, passive: false });
    this.buildTriad();
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    const loop = () => {
      this.controls.update();
      if (this.dirty) this.renderNow();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  private makeControls(): TrackballControls {
    const c = new TrackballControls(this.camera, this.renderer.domElement);
    c.rotateSpeed = 3.0;
    c.zoomSpeed = 1.2;
    c.panSpeed = 0.9;
    c.staticMoving = true;
    c.target.copy(this.center);
    c.addEventListener("change", () => (this.dirty = true));
    return c;
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    e.stopPropagation();
    const px = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.container.clientHeight : 1);
    // A trackpad pinch arrives as a wheel event with ctrlKey and small deltas (Chromium sends about -100·ln(scale)),
    // so it gets a rate that follows the fingers. A two-finger scroll or a mouse wheel zooms 2x per ~350 px.
    const rate = (e.ctrlKey ? 0.01 : 0.002) * this.zoomSpeed;
    this.zoomBy(Math.exp(THREE.MathUtils.clamp(px * rate, -0.5, 0.5)));
  }

  /** Moves the camera away from the target by `factor` (below 1 moves closer). */
  zoomBy(factor: number): void {
    if (!(factor > 0) || factor === 1) return;
    if (this.camera === this.ortho) {
      this.ortho.zoom = THREE.MathUtils.clamp(this.ortho.zoom / factor, 1e-4, 1e4);
      this.ortho.updateProjectionMatrix();
    } else {
      const target = this.controls.target;
      const eye = this.camera.position.clone().sub(target);
      const dist = THREE.MathUtils.clamp(eye.length() * factor, this.radius * 1e-3, this.radius * 1e3);
      this.camera.position.copy(target).addScaledVector(eye.normalize(), dist);
    }
    this.dirty = true;
  }

  requestRender(): void {
    this.dirty = true;
  }

  get isParallel(): boolean {
    return this.camera === this.ortho;
  }

  setParallel(on: boolean): void {
    if (on === this.isParallel) return;
    const from = this.camera;
    const to = on ? this.ortho : this.perspective;
    to.position.copy(from.position);
    to.up.copy(from.up);
    to.quaternion.copy(from.quaternion);
    const target = this.controls.target.clone();
    if (on) {
      // Match the visible size at the target distance.
      const dist = from.position.distanceTo(target);
      const h = dist * Math.tan(THREE.MathUtils.degToRad(this.perspective.fov / 2));
      this.ortho.zoom = 1;
      this.orthoHalfHeight = h;
    } else {
      const h = this.orthoHalfHeight / this.ortho.zoom;
      const dist = h / Math.tan(THREE.MathUtils.degToRad(this.perspective.fov / 2));
      const dir = new THREE.Vector3().subVectors(to.position, target).normalize();
      to.position.copy(target).addScaledVector(dir, dist);
    }
    to.remove(this.headlight);
    this.perspective.remove(this.headlight);
    to.add(this.headlight);
    this.camera = to;
    this.controls.dispose();
    this.controls = this.makeControls();
    this.controls.target.copy(target);
    this.resize();
  }

  private orthoHalfHeight = 1;

  setLighting(on: boolean): void {
    this.ambient.intensity = (on ? 0.55 : 1.0) * Math.PI;
    this.headlight.intensity = on ? 0.5 * Math.PI : 0;
    this.dirty = true;
  }

  resize(): void {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = `${w}px`;
    this.renderer.domElement.style.height = `${h}px`;
    this.perspective.aspect = w / h;
    this.perspective.updateProjectionMatrix();
    const a = w / h;
    this.ortho.left = -this.orthoHalfHeight * a;
    this.ortho.right = this.orthoHalfHeight * a;
    this.ortho.top = this.orthoHalfHeight;
    this.ortho.bottom = -this.orthoHalfHeight;
    this.ortho.updateProjectionMatrix();
    this.controls.handleResize();
    this.dirty = true;
  }

  /** Bounding sphere of the visible scene content. */
  setBounds(box: THREE.Box3): void {
    if (box.isEmpty()) return;
    const s = box.getBoundingSphere(new THREE.Sphere());
    this.center.copy(s.center);
    this.radius = s.radius || 1;
  }

  view(dir: ViewDir, thinAxis: number | null = null): void {
    const d = new THREE.Vector3();
    const up = new THREE.Vector3(0, 0, 1);
    switch (dir) {
      case "+X": d.set(1, 0, 0); break;
      case "-X": d.set(-1, 0, 0); break;
      case "+Y": d.set(0, 1, 0); break;
      case "-Y": d.set(0, -1, 0); break;
      case "+Z": d.set(0, 0, 1); up.set(0, 1, 0); break;
      case "-Z": d.set(0, 0, -1); up.set(0, 1, 0); break;
      case "iso":
        if (thinAxis === 2) { d.set(0, 0, 1); up.set(0, 1, 0); }
        else if (thinAxis === 1) { d.set(0, -1, 0); }
        else if (thinAxis === 0) { d.set(1, 0, 0); }
        else d.copy(this.isoDir).normalize();
        break;
    }
    const fov = THREE.MathUtils.degToRad(this.perspective.fov);
    const aspect = this.perspective.aspect;
    const fit = Math.min(Math.tan(fov / 2), Math.tan(fov / 2) * aspect);
    const dist = (this.radius / fit) * 1.08;
    const target = this.center.clone();
    this.camera.position.copy(target).addScaledVector(d, dist);
    this.camera.up.copy(up);
    this.camera.lookAt(target);
    this.orthoHalfHeight = (this.radius * 1.08) / Math.min(1, aspect);
    this.ortho.zoom = 1;
    this.controls.target.copy(target);
    this.resize();
  }

  renderNow(): void {
    this.dirty = false;
    // Keep the depth range tight around the data.
    const dist = this.camera.position.distanceTo(this.controls.target);
    const toCenter = this.camera.position.distanceTo(this.center);
    const near = Math.max(toCenter - this.radius * 1.5, dist * 0.002, this.radius * 1e-4);
    const far = toCenter + this.radius * 3;
    if (this.camera.near !== near || this.camera.far !== far) {
      this.camera.near = near;
      this.camera.far = far;
      this.camera.updateProjectionMatrix();
    }
    this.onBeforeRender?.(this.camera);
    const r = this.renderer;
    const w = r.domElement.width;
    const h = r.domElement.height;
    r.setScissorTest(false);
    r.setViewport(0, 0, w / r.getPixelRatio(), h / r.getPixelRatio());
    r.render(this.scene, this.camera);
    // Axes triad in the lower left corner.
    const size = 90;
    r.autoClear = false;
    r.clearDepth();
    r.setScissorTest(true);
    r.setScissor(8, 8, size, size);
    r.setViewport(8, 8, size, size);
    this.triadCamera.position.set(0, 0, 4).applyQuaternion(this.camera.quaternion);
    this.triadCamera.quaternion.copy(this.camera.quaternion);
    r.render(this.triadScene, this.triadCamera);
    r.setScissorTest(false);
    r.autoClear = true;
    r.setViewport(0, 0, w / r.getPixelRatio(), h / r.getPixelRatio());
    this.onAfterRender?.();
  }

  private buildTriad(): void {
    const axes: [THREE.Vector3, string, string][] = [
      [new THREE.Vector3(1, 0, 0), "#f06464", "X"],
      [new THREE.Vector3(0, 1, 0), "#7ad151", "Y"],
      [new THREE.Vector3(0, 0, 1), "#5aa9f0", "Z"],
    ];
    for (const [dir, color, label] of axes) {
      const arrow = new THREE.ArrowHelper(dir, new THREE.Vector3(), 1, new THREE.Color(color).getHex(), 0.25, 0.12);
      this.triadScene.add(arrow);
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 64;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = color;
      ctx.font = "bold 44px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, 32, 34);
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), depthTest: false }));
      sprite.position.copy(dir).multiplyScalar(1.38);
      sprite.scale.setScalar(0.5);
      this.triadScene.add(sprite);
    }
  }

  /** Objects hit under the given client position, nearest first. */
  pick(clientX: number, clientY: number, objects: THREE.Object3D[]): THREE.Intersection[] {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    return ray.intersectObjects(objects, false);
  }

  /**
   * Picture rendered at `scale` times the current resolution (high-resolution export), as a new canvas. The scale is
   * limited so that the image stays within the GPU's maximum size.
   */
  snapshotAt(scale: number): HTMLCanvasElement {
    const r = this.renderer;
    const base = r.getPixelRatio();
    const gl = r.getContext();
    const dims = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
    const maxDim = Math.min(dims[0], dims[1], gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number, 16384);
    const css = Math.max(this.container.clientWidth, this.container.clientHeight, 1);
    const s = Math.max(1, Math.min(scale, maxDim / (css * base)));
    if (s !== 1) {
      r.setPixelRatio(base * s);
      this.resize();
    }
    this.renderNow();
    const out = document.createElement("canvas");
    out.width = r.domElement.width;
    out.height = r.domElement.height;
    out.getContext("2d")!.drawImage(r.domElement, 0, 0);
    if (s !== 1) {
      r.setPixelRatio(base);
      this.resize();
      this.renderNow();
    }
    return out;
  }

  /** Current picture (WebGL canvas), rendered just now so that the drawing buffer is valid. */
  snapshot(): HTMLCanvasElement {
    this.renderNow();
    return this.renderer.domElement;
  }
}
