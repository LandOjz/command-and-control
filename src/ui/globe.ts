/**
 * The home-screen Earth.
 *
 * Real satellite imagery wrapped on a sphere: the same tiles the missions use,
 * at world zoom. The sphere is solved per pixel in a shader, so there is no mesh
 * and the edge is always clean. Pins are projected with the same maths in
 * script, which keeps them locked to the ground as it turns.
 */

import { TILE_SOURCES } from '../map/tiles';

const VERT = `attribute vec2 p; varying vec2 v; void main(){ v=p; gl_Position=vec4(p,0.,1.); }`;

const FRAG = `precision highp float;
varying vec2 v;
uniform vec2 res; uniform vec2 centre; uniform float radius; uniform float lon0; uniform float lat0;
uniform sampler2D tex; uniform float ready;
const float PI=3.14159265359;
void main(){
  vec2 px=(v*.5+.5)*res;
  vec2 q=(px-centre)/radius;
  float r2=dot(q,q); float r=sqrt(r2);
  if(r2>1.){ gl_FragColor=vec4(0.); return; }
  float z=sqrt(1.-r2);
  float cl=cos(lat0), sl=sin(lat0);
  float lat=asin(clamp(q.y*cl+z*sl,-1.,1.));
  float lon=lon0+atan(q.x,z*cl-q.y*sl);
  float my=.5-log(tan(PI*.25+clamp(lat,-1.4844,1.4844)*.5))/(2.*PI);
  vec2 uv=vec2(fract(lon/(2.*PI)+.5),my);
  vec3 photo=texture2D(tex,uv).rgb;
  // Graded like a feed, not a holiday: colour drained, sea nearly black.
  float lum=dot(photo,vec3(.3,.59,.11));
  float land=smoothstep(.02,.16,photo.r+photo.g*.5-photo.b*.8+.03);
  photo=mix(vec3(lum)*vec3(.62,.95,1.),photo,.34)*mix(.5,1.25,land);
  vec3 c=mix(vec3(.02,.07,.09),photo,ready);
  float light=dot(vec3(q,z),normalize(vec3(-.5,.45,.75)));
  c*=.16+1.15*smoothstep(-.15,.95,light);
  // Lines of latitude and longitude, every fifteen degrees.
  vec2 deg=vec2(lon,lat)*180./PI/15.;
  vec2 g=abs(fract(deg+.5)-.5)*15.*PI/180.*radius*vec2(cos(lat),1.)*z;
  float line=1.-smoothstep(.4,1.5,min(g.x,g.y));
  c+=vec3(.22,.75,.8)*line*.26*smoothstep(.05,.4,z);
  // Just enough on the rim to hold the edge against the dark.
  c+=vec3(.25,.62,.85)*pow(1.-z,3.2)*.15*smoothstep(-.4,.7,light);
  float edge=smoothstep(1.,1.-2.5/radius,r);
  gl_FragColor=vec4(c*edge,edge);
}`;

export interface Pin {
  key: string;
  lat: number;
  lon: number;
  label: string;
  /** Its risk colour, or grey while that is being worked out. */
  colour: string;
  /** Hollow until somebody has marked its cars and walls. */
  live: boolean;
  dim: boolean;
}

const RAD = Math.PI / 180;

export class Globe {
  pins: Pin[] = [];
  selected: string | null = null;
  onPick: (key: string) => void = () => {};
  /** The part of the screen the globe may use, clear of any panels. */
  area: () => { x: number; y: number; w: number; h: number } = () => ({
    x: 0, y: 0, w: this.overlay.clientWidth, h: this.overlay.clientHeight,
  });
  /** Eased centre and radius, so opening a panel slides the Earth aside. */
  private c = { x: 0, y: 0, r: 0 };
  /** 1 is the whole Earth. */
  private zoom = 1;
  private pinch = 0;
  private touches = new Map<number, { x: number; y: number }>();

  private gl: WebGLRenderingContext | null;
  private ctx: CanvasRenderingContext2D;
  private loc: Record<string, WebGLUniformLocation | null> = {};
  private lon = 10 * RAD;
  private lat = 24 * RAD;
  private spinTo: { lon: number; lat: number } | null = null;
  private drag: { x: number; y: number; moved: number } | null = null;
  private idle = 0;
  private hover: string | null = null;
  private running = false;
  private ready = 0;
  private last = 0;
  private spots: Array<{ key: string; x: number; y: number }> = [];
  private calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(private earth: HTMLCanvasElement, private overlay: HTMLCanvasElement) {
    this.gl = earth.getContext('webgl', { premultipliedAlpha: true, antialias: false });
    this.ctx = overlay.getContext('2d')!;
    if (this.gl) this.setup(this.gl);

    overlay.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = overlay.getBoundingClientRect();
      this.zoomBy(Math.exp(-Math.max(-60, Math.min(60, e.deltaY * (e.deltaMode ? 20 : 1))) * (e.ctrlKey ? 0.012 : 0.004)), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    overlay.addEventListener('dblclick', (e) => {
      const r = overlay.getBoundingClientRect();
      if (!this.at(e.clientX - r.left, e.clientY - r.top)) this.zoomBy(2, e.clientX - r.left, e.clientY - r.top);
    });
    overlay.addEventListener('pointercancel', (e) => { this.touches.delete(e.pointerId); this.drag = null; });
    overlay.addEventListener('pointerdown', (e) => {
      this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.pinch = 0;
      this.drag = { x: e.clientX, y: e.clientY, moved: 0 };
      this.spinTo = null;
      overlay.setPointerCapture(e.pointerId);
    });
    overlay.addEventListener('pointermove', (e) => {
      const r = overlay.getBoundingClientRect();
      if (this.touches.has(e.pointerId)) this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.touches.size === 2) {
        const [a, b] = [...this.touches.values()];
        const wide = Math.hypot(a.x - b.x, a.y - b.y);
        if (this.pinch) this.zoomBy(wide / this.pinch, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
        this.pinch = wide;
        this.drag = { x: e.clientX, y: e.clientY, moved: 99 };
        return;
      }
      this.hover = this.at(e.clientX - r.left, e.clientY - r.top);
      overlay.style.cursor = this.hover ? 'pointer' : this.drag ? 'grabbing' : 'grab';
      if (!this.drag) return;
      const dx = e.clientX - this.drag.x;
      const dy = e.clientY - this.drag.y;
      this.drag.moved += Math.abs(dx) + Math.abs(dy);
      this.lon -= dx / this.radius();
      this.lat = Math.max(-1.35, Math.min(1.35, this.lat + dy / this.radius()));
      this.drag.x = e.clientX;
      this.drag.y = e.clientY;
      this.idle = 2.5;
    });
    overlay.addEventListener('pointerup', (e) => {
      this.touches.delete(e.pointerId);
      this.pinch = 0;
      const r = overlay.getBoundingClientRect();
      const click = this.drag && this.drag.moved < 6;
      this.drag = null;
      const key = click ? this.at(e.clientX - r.left, e.clientY - r.top) : null;
      if (key) this.onPick(key);
    });
  }

  /** Turn the Earth until this place faces the player. */
  focus(key: string): void {
    const pin = this.pins.find((p) => p.key === key);
    this.selected = key;
    if (!pin) return;
    this.spinTo = { lon: pin.lon * RAD, lat: Math.max(-0.9, Math.min(0.9, pin.lat * RAD)) };
  }

  /** In or out, keeping the ground under the pointer where it is. */
  zoomBy(by: number, x = this.c.x, y = this.c.y): void {
    const before = this.zoom;
    this.zoom = Math.max(1, Math.min(6, this.zoom * by));
    const k = this.zoom / before;
    if (k === 1) return;
    const held = this.under(x, y);
    this.c.r *= k;
    for (let i = 0; held && i < 4; i++) {
      const now = this.under(x, y);
      if (!now) break;
      this.lon += Math.atan2(Math.sin(held.lon - now.lon), Math.cos(held.lon - now.lon));
      this.lat = Math.max(-1.35, Math.min(1.35, this.lat + held.lat - now.lat));
    }
    // Over a close map the words along the bottom need something behind them.
    this.overlay.parentElement?.classList.toggle('near', this.zoom > 1.25);
    this.spinTo = null;
    this.idle = 2.5;
  }

  /** The place on the ground at a point of the screen, in radians. */
  private under(x: number, y: number): { lat: number; lon: number } | null {
    const qx = (x - this.c.x) / this.radius();
    const qy = -(y - this.c.y) / this.radius();
    const r2 = qx * qx + qy * qy;
    if (r2 > 0.97) return null;
    const z = Math.sqrt(1 - r2);
    const cl = Math.cos(this.lat);
    const sl = Math.sin(this.lat);
    return { lat: Math.asin(Math.max(-1, Math.min(1, qy * cl + z * sl))), lon: this.lon + Math.atan2(qx, z * cl - qy * sl) };
  }

  release(): void {
    this.selected = null;
    this.spinTo = null;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    requestAnimationFrame(this.frame);
  }

  stop(): void {
    this.running = false;
  }

  private radius(): number {
    return Math.max(1, this.c.r);
  }

  private setup(gl: WebGLRenderingContext): void {
    const shader = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error('[globe]', gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const p = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(p);
    gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
    for (const n of ['res', 'centre', 'radius', 'lon0', 'lat0', 'ready']) this.loc[n] = gl.getUniformLocation(prog, n);

    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array([5, 18, 24]));
    void this.loadEarth(gl);
  }

  private async loadEarth(gl: WebGLRenderingContext): Promise<void> {
    // The first look has to be quick. The sharper one, for zooming in, follows it.
    await this.loadTiles(gl, 3);
    if (gl.getParameter(gl.MAX_TEXTURE_SIZE) >= 4096) await this.loadTiles(gl, 4);
  }

  private async loadTiles(gl: WebGLRenderingContext, z: number): Promise<void> {
    const n = 1 << z;
    const world = document.createElement('canvas');
    world.width = world.height = n * 256;
    const g = world.getContext('2d')!;
    let good = 0;
    await Promise.all(
      Array.from({ length: n * n }, (_, i) => new Promise<void>((done) => {
        const x = i % n;
        const y = (i / n) | 0;
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => { g.drawImage(img, x * 256, y * 256); good++; done(); };
        img.onerror = () => done();
        img.src = TILE_SOURCES.esri.url(z, x, y);
      })),
    );
    // A sharper Earth with holes in it is worse than the one already there.
    if (!good || (z > 3 && good < n * n)) return;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, world);
    this.ready = Math.max(this.ready, 0.001);
  }

  private at(x: number, y: number): string | null {
    let best: string | null = null;
    let d = 16;
    for (const s of this.spots) {
      const q = Math.hypot(s.x - x, s.y - y);
      if (q < d) { d = q; best = s.key; }
    }
    return best;
  }

  private frame = (now: number): void => {
    if (!this.running) return;
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;

    if (this.spinTo) {
      const k = 1 - Math.exp(-dt * 3.2);
      let d = (this.spinTo.lon - this.lon) % (Math.PI * 2);
      if (d > Math.PI) d -= Math.PI * 2;
      if (d < -Math.PI) d += Math.PI * 2;
      this.lon += d * k;
      this.lat += (this.spinTo.lat - this.lat) * k;
    } else if (!this.drag) {
      this.idle = Math.max(0, this.idle - dt);
      // Zoomed in, somebody is looking at something. It stays put.
      if (!this.idle && !this.hover && !this.calm && this.zoom < 1.3) this.lon += dt * 0.055;
    }
    if (this.ready > 0 && this.ready < 1) this.ready = Math.min(1, this.ready + dt * 1.2);

    const a = this.area();
    const to = { x: a.x + a.w / 2, y: a.y + a.h / 2, r: Math.min(a.w, a.h) * 0.43 * this.zoom };
    const k = this.c.r ? 1 - Math.exp(-dt * 6) : 1;
    this.c.x += (to.x - this.c.x) * k;
    this.c.y += (to.y - this.c.y) * k;
    this.c.r += (to.r - this.c.r) * k;

    this.draw(now);
    requestAnimationFrame(this.frame);
  };

  private draw(now: number): void {
    const w = this.overlay.clientWidth;
    const h = this.overlay.clientHeight;
    if (!w || !h) return;
    const dpr = Math.min(2, devicePixelRatio || 1);
    for (const c of [this.earth, this.overlay]) {
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
      }
    }
    const R = this.radius();
    const gl = this.gl;
    if (gl) {
      gl.viewport(0, 0, this.earth.width, this.earth.height);
      gl.uniform2f(this.loc.res, this.earth.width, this.earth.height);
      gl.uniform2f(this.loc.centre, this.c.x * dpr, this.earth.height - this.c.y * dpr);
      gl.uniform1f(this.loc.radius, R * dpr);
      gl.uniform1f(this.loc.lon0, this.lon);
      gl.uniform1f(this.loc.lat0, this.lat);
      gl.uniform1f(this.loc.ready, this.ready);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    const g = this.ctx;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    this.spots = [];
    for (const p of this.pins) {
      const la = p.lat * RAD;
      const dl = p.lon * RAD - this.lon;
      const z = Math.sin(this.lat) * Math.sin(la) + Math.cos(this.lat) * Math.cos(la) * Math.cos(dl);
      if (z < 0.05) continue;
      const x = this.c.x + R * Math.cos(la) * Math.sin(dl);
      const y = this.c.y - R * (Math.cos(this.lat) * Math.sin(la) - Math.sin(this.lat) * Math.cos(la) * Math.cos(dl));
      if (x < -20 || y < -20 || x > w + 20 || y > h + 20) continue;
      if (!p.dim) this.spots.push({ key: p.key, x, y });

      const chosen = p.key === this.selected;
      const on = chosen || p.key === this.hover;
      const alpha = (p.dim ? 0.16 : 1) * Math.min(1, z * 4);
      g.globalAlpha = alpha * 0.22;
      g.fillStyle = p.colour;
      g.beginPath();
      g.arc(x, y, on ? 14 : 9, 0, Math.PI * 2);
      g.fill();
      g.globalAlpha = alpha;
      g.lineWidth = 2;
      g.strokeStyle = p.live ? 'rgba(3,12,14,0.9)' : p.colour;
      g.beginPath();
      g.arc(x, y, on ? 5.5 : 4, 0, Math.PI * 2);
      if (p.live) g.fill();
      g.stroke();
      if (!on) {
        // Close enough for there to be room, every place says its name.
        if (this.zoom > 2.2 && !p.dim) this.name(g, p.label, x, y - 13, 10);
        continue;
      }

      // Brackets close on the one that is chosen.
      const s = chosen ? 15 + Math.sin(now / 420) * 1.5 : 13;
      g.strokeStyle = p.colour;
      g.lineWidth = 1.6;
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        g.beginPath();
        g.moveTo(x + sx * s, y + sy * (s - 6));
        g.lineTo(x + sx * s, y + sy * s);
        g.lineTo(x + sx * (s - 6), y + sy * s);
        g.stroke();
      }
      this.name(g, p.label, x, y - s - 9, 12);
    }
    g.globalAlpha = 1;
  }

  private name(g: CanvasRenderingContext2D, label: string, x: number, y: number, size: number): void {
    g.font = `700 ${size}px ui-monospace, monospace`;
    g.textAlign = 'center';
    g.lineWidth = 4;
    g.lineJoin = 'round';
    g.strokeStyle = 'rgba(3,12,14,0.9)';
    g.strokeText(label.toUpperCase(), x, y);
    g.fillStyle = '#ffffff';
    g.fillText(label.toUpperCase(), x, y);
  }

  /** The place in the middle of the view, in degrees. */
  get centre(): { lat: number; lon: number } {
    let lon = (this.lon / RAD) % 360;
    if (lon > 180) lon -= 360;
    if (lon < -180) lon += 360;
    return { lat: this.lat / RAD, lon };
  }
}
