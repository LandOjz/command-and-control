/**
 * The way to the desk: headset on, sign in, and into the screen.
 *
 * It plays over the time the photo needs to load anyway, and the screen on the desk
 * shows the real picture, so going into it is going into the mission. Nothing else in
 * the game knows about it: `signIn` is called from one place and can be taken out there.
 */

const OFF = 'cc.desk';
export const deskOn = (): boolean => { try { return localStorage.getItem(OFF) !== 'off'; } catch { return true; } };
export const setDesk = (on: boolean): void => { try { localStorage.setItem(OFF, on ? 'on' : 'off'); } catch { /* Stays as it was. */ } };

export interface Desk {
  /** The picture is up. Resolves once the player is through the screen, or has skipped. */
  enter(feed: HTMLCanvasElement, begin: () => void): Promise<void>;
  /** What is being waited for, for the screen to show. */
  note(text: string): void;
  close(): void;
}

// Seconds.
const LIFT = 0.55;
const WORN = 1.75;
const TYPE = 1.95;
const GRANTED = 3.35;
const READY = 4.75;
const ZOOM = 1.15;

const clamp = (v: number) => Math.max(0, Math.min(1, v));
const ease = (v: number) => { const k = clamp(v); return k * k * (3 - 2 * k); };

export function signIn(o: { operation: string; place: string; team: string[]; frame: () => DOMRect }): Desk {
  const c = document.createElement('canvas');
  c.className = 'desk';
  const hint = document.createElement('div');
  hint.className = 'desk-hint';
  hint.textContent = 'Any key to skip';
  document.body.append(c, hint);
  const g = c.getContext('2d')!;
  const began = performance.now();
  let status = '';
  let feed: HTMLCanvasElement | null = null;
  let begin: (() => void) | null = null;
  let zoomAt = -1;
  let gone = false;
  let done: () => void = () => undefined;

  const close = () => {
    if (gone) return;
    gone = true;
    window.removeEventListener('keydown', key, true);
    c.remove();
    hint.remove();
    done();
  };
  const skip = () => { if (begin) { const b = begin; begin = null; b(); } close(); };
  const key = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.key === 'Shift') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    // The Enter that sent the team in is not somebody asking to skip.
    if (!e.repeat && performance.now() - began > 350) skip();
  };
  window.addEventListener('keydown', key, true);
  c.addEventListener('click', skip);

  const text = (s: string, x: number, y: number, size: number, colour: string, align: CanvasTextAlign = 'left', weight = 600) => {
    g.font = `${weight} ${size}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    g.textAlign = align;
    g.fillStyle = colour;
    g.fillText(s, x, y);
  };
  const round = (x: number, y: number, w: number, h: number, r: number) => { g.beginPath(); g.roundRect(x, y, w, h, r); };

  /** What is on the middle screen, in a box 1000 wide. */
  const screen = (t: number, w: number, h: number) => {
    g.save();
    g.beginPath(); g.rect(0, 0, w, h); g.clip();
    g.fillStyle = '#041114';
    g.fillRect(0, 0, w, h);
    if (feed && zoomAt >= 0) {
      g.drawImage(feed, 0, 0, w, h);
      const k = 1 - clamp((t - zoomAt) / 0.35);
      if (k > 0) { g.fillStyle = `rgba(200,255,244,${k})`; g.fillRect(0, 0, w, h); }
    } else {
      g.strokeStyle = 'rgba(90,209,255,0.07)';
      g.lineWidth = 1;
      g.beginPath();
      for (let x = 0; x <= w; x += 50) { g.moveTo(x, 0); g.lineTo(x, h); }
      for (let y = 0; y <= h; y += 50) { g.moveTo(0, y); g.lineTo(w, y); }
      g.stroke();
      g.fillStyle = '#0a2a2e';
      g.fillRect(0, 0, w, 44);
      text('◈ COMMAND&CONTROL', 22, 30, 20, '#bff6ec', 'left', 800);
      text('SECURE TERMINAL 04', w - 22, 29, 16, '#6fa6a4', 'right');
      const mid = h / 2;
      if (t < GRANTED) {
        text('OPERATOR SIGN-IN', w / 2, mid - 92, 30, '#e9fffb', 'center', 800);
        g.strokeStyle = '#2f6f74';
        g.lineWidth = 2;
        g.strokeRect(w / 2 - 210, mid - 54, 420, 54);
        g.strokeRect(w / 2 - 210, mid + 18, 420, 54);
        text('ACTUAL', w / 2 - 192, mid - 19, 24, '#dff3f1');
        const n = Math.floor(clamp((t - TYPE) / (GRANTED - TYPE - 0.22)) * 10);
        text('●'.repeat(n) + (Math.floor(t * 3) % 2 && t > WORN ? '▌' : ''), w / 2 - 192, mid + 53, 24, '#7dffd4');
        text('PASSCODE', w / 2 + 196, mid + 51, 14, '#4c7d7d', 'right');
      } else {
        const k = clamp((t - GRANTED) / 0.18);
        g.fillStyle = `rgba(125,255,212,${0.2 * (1 - clamp((t - GRANTED) / 0.6)) + 0.05})`;
        g.fillRect(0, 44, w, h);
        g.save();
        g.translate(w / 2, 128);
        g.scale(1.3 - 0.3 * k, 1.3 - 0.3 * k);
        g.globalAlpha = k;
        g.strokeStyle = '#7dffd4';
        g.lineWidth = 3;
        g.strokeRect(-190, -34, 380, 56);
        text('ACCESS GRANTED', 0, 6, 34, '#7dffd4', 'center', 800);
        g.restore();
        const rows: Array<[string, string, number]> = [
          [o.operation, '', 0.2],
          [o.place.toUpperCase(), '', 0.32],
          ...o.team.slice(0, 6).map((m, i): [string, string, number] => [m, 'ON THE NET', 0.42 + i * 0.09]),
          ['SATELLITE', feed ? 'PICTURE UP' : status || 'CONNECTING', 0.95],
        ];
        rows.forEach(([a, b, at], i) => {
          if (t < GRANTED + at) return;
          const y = 208 + i * Math.min(36, (h - 230) / rows.length);
          const last = i === rows.length - 1;
          text(a, w * 0.24, y, i ? 18 : 26, i > 1 ? '#a9cfcc' : i ? '#ffffff' : '#ffd08a', 'left', i ? 600 : 800);
          text(b, w * 0.76, y, 18, last && !feed ? '#ffd08a' : '#7dffd4', 'right');
        });
      }
    }
    g.restore();
  };

  /** Somebody's forearm, glove and fingers, seen from behind them. `s` mirrors it. */
  const hand = (x: number, y: number, s: number, tilt: number, tap: number, grip = 0) => {
    g.save();
    g.translate(x, y);
    g.scale(s, 1);
    g.rotate(tilt);
    // Sleeve, then watch strap, then glove: one long shape running off the bottom.
    const arm = g.createLinearGradient(-70, 0, 90, 0);
    arm.addColorStop(0, '#0b1412'); arm.addColorStop(0.45, '#26352e'); arm.addColorStop(1, '#0a110f');
    g.fillStyle = arm;
    g.beginPath();
    g.moveTo(-42, 70); g.bezierCurveTo(-66, 190, -110, 330, -130, 620);
    g.lineTo(130, 620); g.bezierCurveTo(100, 330, 62, 190, 46, 70); g.closePath(); g.fill();
    g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 5;
    for (const q of [150, 210, 290]) { g.beginPath(); g.moveTo(-60 - q * 0.12, q); g.quadraticCurveTo(0, q + 22, 56 + q * 0.12, q - 6); g.stroke(); }
    g.fillStyle = '#0a0d0d'; round(-50, 84, 104, 26, 8); g.fill();
    if (s < 0) { g.fillStyle = '#10181a'; round(-28, 74, 56, 46, 9); g.fill(); g.fillStyle = '#5fe0c4'; round(-17, 84, 34, 25, 3); g.fill(); }
    const palm = g.createLinearGradient(0, -40, 0, 90);
    palm.addColorStop(0, '#2c3a36'); palm.addColorStop(1, '#141d1b');
    // Fingers first, so that the back of the hand lies over their roots.
    [-36, -12, 13, 36].forEach((fx, i) => {
      const down = (Math.sin(tap * 17 + i * 2.1) > 0.55 ? 7 : 0) * (tap ? 1 : 0);
      const long = [58, 74, 72, 54][i] * (1 - grip * 0.45);
      g.save();
      g.translate(fx, -22);
      g.rotate((fx / 36) * 0.16);
      g.fillStyle = '#1c2725'; round(-11, -long + down, 22, long + 24, 11); g.fill();
      // The gloves stop short of the fingertips.
      g.fillStyle = '#a5785c'; round(-9.5, -long + down, 19, 27, 9.5); g.fill();
      g.fillStyle = 'rgba(190,255,240,0.22)'; round(-6, -long + down + 1, 12, 5, 3); g.fill();
      g.restore();
    });
    g.fillStyle = palm; round(-50, -34, 100, 122, 34); g.fill();
    g.fillStyle = '#0d1413'; round(-37, -22, 74, 17, 8); g.fill();
    g.save();
    g.translate(48, 24); g.rotate(0.75 - grip * 0.3);
    g.fillStyle = '#1c2725'; round(-12, -52, 25, 74, 12); g.fill();
    g.fillStyle = '#a5785c'; round(-10, -52, 21, 26, 10); g.fill();
    g.restore();
    g.restore();
  };

  /** One side of the headset. */
  const cup = (x: number, y: number, s: number, size: number) => {
    g.save();
    g.translate(x, y);
    g.scale(s * size, size);
    const r = g.createRadialGradient(-12, -14, 6, 0, 0, 66);
    r.addColorStop(0, '#3a4744'); r.addColorStop(1, '#0c1211');
    g.fillStyle = '#070a0a'; round(-14, -56, 52, 112, 24); g.fill();
    g.fillStyle = r; round(-46, -62, 62, 124, 27); g.fill();
    g.strokeStyle = 'rgba(160,240,225,0.25)'; g.lineWidth = 2; g.stroke();
    g.fillStyle = '#131b1a'; round(-38, -20, 18, 40, 7); g.fill();
    g.restore();
  };

  const paint = () => {
    if (gone) return;
    const now = performance.now();
    const t = (now - began) / 1000;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const [W, H] = [window.innerWidth, window.innerHeight];
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
    if (zoomAt < 0 && feed && t >= READY) { zoomAt = t; const b = begin; begin = null; b?.(); }
    // Nobody sits at a desk for ever because a photo will not come.
    if (t > 25 && !feed) { close(); return; }
    const k = zoomAt < 0 ? 0 : clamp((t - zoomAt) / ZOOM);
    if (k >= 1) {
      // The picture on the desk and the one underneath are now the same picture.
      close();
      return;
    }

    // The room is laid out 1600 by 900 and fitted to the window.
    const target = o.frame();
    const [sw, sh] = [640, (640 * target.height) / Math.max(1, target.width)];
    const [sx, sy] = [800 - sw / 2, 385 - sh / 2];
    const fit = Math.max(W / 1600, H / 900);
    const breath = Math.sin(t * 1.3) * 3 * (1 - k);
    const settle = 1 + 0.05 * ease(t / READY);
    const near = fit * settle;
    // Going in: the screen grows until it lies exactly over the real one.
    const z = near * ((target.width / sw) / near) ** ease(k ** 1.35);
    const e = zoomAt < 0 ? 0 : (z - near) / Math.max(0.001, target.width / sw - near);
    const from = { x: W / 2 - 800 * near, y: H / 2 - 450 * near + breath };
    const to = { x: target.left - (sx * target.width) / sw, y: target.top - (sy * target.width) / sw };
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#020607';
    g.fillRect(0, 0, W, H);
    g.save();
    g.translate(from.x + (to.x - from.x) * e, from.y + (to.y - from.y) * e);
    g.scale(z, z);

    const lit = 0.55 + 0.45 * ease((t - GRANTED) / 0.4);
    // The back wall, and the light the screens throw on it.
    const wall = g.createRadialGradient(800, 330, 60, 800, 330, 980);
    wall.addColorStop(0, `rgba(34,92,92,${0.75 * lit})`); wall.addColorStop(0.45, `rgba(12,38,41,${0.8 * lit})`); wall.addColorStop(1, 'rgba(2,8,9,0)');
    g.fillStyle = wall; g.fillRect(-300, -300, 2200, 1500);
    // Other people at work in the dark, and the clocks above them.
    for (const [px, py, s] of [[150, 372, 1], [1452, 366, 1.05], [318, 338, 0.7], [1300, 340, 0.72]] as const) {
      g.fillStyle = `rgba(90,209,220,${0.16 * lit})`; g.fillRect(px - 52 * s, py - 66 * s, 104 * s, 62 * s);
      g.fillStyle = '#030a0b';
      g.beginPath(); g.arc(px + Math.sin(t + px) * 1.5, py - 26 * s, 19 * s, 0, Math.PI * 2); g.fill();
      round(px - 38 * s, py - 8 * s, 76 * s, 90 * s, 22 * s); g.fill();
    }
    const clock = new Date();
    ([['LOCAL', 0], ['ZULU', 1]] as const).forEach(([label, zulu], i) => {
      const [hh, mm, ss] = zulu ? [clock.getUTCHours(), clock.getUTCMinutes(), clock.getUTCSeconds()] : [clock.getHours(), clock.getMinutes(), clock.getSeconds()];
      const x = 690 + i * 220;
      g.fillStyle = '#04090a'; round(x - 88, 62, 176, 62, 6); g.fill();
      text([hh, mm, ss].map((n) => String(n).padStart(2, '0')).join(':'), x, 97, 27, '#ff7a5c', 'center', 700);
      text(label, x, 115, 10, '#8a6a5e', 'center');
    });

    // Desk.
    const desk = g.createLinearGradient(0, 590, 0, 900);
    desk.addColorStop(0, '#12302f'); desk.addColorStop(0.25, '#0a1b1c'); desk.addColorStop(1, '#030909');
    g.fillStyle = desk;
    g.beginPath(); g.moveTo(-300, 640); g.lineTo(170, 590); g.lineTo(1430, 590); g.lineTo(1900, 640); g.lineTo(1900, 1300); g.lineTo(-300, 1300); g.fill();
    const shine = g.createRadialGradient(800, 610, 10, 800, 620, 430);
    shine.addColorStop(0, `rgba(125,255,225,${0.26 * lit})`); shine.addColorStop(1, 'rgba(125,255,225,0)');
    g.fillStyle = shine; g.fillRect(200, 590, 1200, 260);

    // The two screens at the sides, turned in a little.
    for (const s of [-1, 1]) {
      g.save();
      g.translate(800 + s * (sw / 2 + 34), 385);
      g.transform(1, s * 0.09, 0, 1, 0, 0);
      const w = 300;
      const x = s > 0 ? 0 : -w;
      g.fillStyle = '#05090a'; round(x - 9, -138, w + 18, 268, 8); g.fill();
      g.fillStyle = '#04161a'; g.fillRect(x, -128, w, 246);
      g.globalAlpha = 0.35 + 0.65 * ease((t - GRANTED - 0.1) / 0.3);
      if (s < 0) {
        // Radio traffic, one line per channel.
        for (let i = 0; i < 6; i++) {
          g.strokeStyle = i === 2 ? '#ffd08a' : '#4fd8c0';
          g.lineWidth = 1.6;
          g.beginPath();
          for (let q = 0; q <= w - 40; q += 4) {
            const loud = Math.max(0, Math.sin(t * 1.7 + i * 1.9 + q * 0.012)) * 13;
            g.lineTo(x + 20 + q, -98 + i * 38 + Math.sin(q * 0.55 + t * 21 + i) * loud);
          }
          g.stroke();
        }
      } else {
        for (let i = 0; i < 13; i++) {
          const seed = Math.sin((i + Math.floor(t * 4)) * 91.7) * 1000;
          const n = Math.abs(Math.floor(seed));
          text(`${String(n * 7919 % 100000).padStart(5, '0')}  ${['GRID', 'WIND', 'LINK', 'FUEL', 'RELAY'][n % 5]}  ${'▮'.repeat(1 + (n % 7))}`, x + 16, -102 + i * 17.5, 12.5, i ? '#3f9d97' : '#c9fff4');
        }
      }
      g.restore();
    }

    // The middle one.
    g.fillStyle = '#080d0d';
    g.beginPath(); g.moveTo(740, sy + sh); g.lineTo(860, sy + sh); g.lineTo(890, 618); g.lineTo(710, 618); g.fill();
    g.shadowColor = `rgba(110,255,226,${0.5 * lit})`; g.shadowBlur = 60;
    g.fillStyle = '#070b0b'; round(sx - 13, sy - 13, sw + 26, sh + 30, 9); g.fill();
    g.shadowBlur = 0;
    g.save();
    g.translate(sx, sy);
    g.scale(sw / 1000, sw / 1000);
    screen(t, 1000, (1000 * sh) / sw);
    g.restore();

    // Keyboard, a mug and a map, all of it lit from the screen.
    g.fillStyle = '#071011';
    g.beginPath(); g.moveTo(548, 664); g.lineTo(1052, 664); g.lineTo(1088, 790); g.lineTo(512, 790); g.fill();
    for (let r = 0; r < 5; r++) for (let q = 0; q < 14; q++) {
      const half = 244 + r * 6.4;
      const w = (half * 2) / 14;
      const hit = t > TYPE && t < GRANTED - 0.1 && (r * 14 + q * 3 + Math.floor(t * 13) * 11) % 41 === 0;
      g.fillStyle = hit ? '#9dffe8' : `rgba(${28 + r * 2},${62 + r * 3},${64 + r * 3},${0.75 * lit + 0.1})`;
      round(800 - half + q * w + 2, 672 + r * 22.5, w - 4, 18.5, 3); g.fill();
    }
    g.fillStyle = '#0b1516'; g.beginPath(); g.ellipse(1212, 700, 42, 15, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#16211f'; round(1172, 640, 80, 60, 10); g.fill();
    g.strokeStyle = '#16211f'; g.lineWidth = 9; g.beginPath(); g.arc(1258, 668, 17, -1.4, 1.4); g.stroke();
    g.fillStyle = '#060a0a'; g.beginPath(); g.ellipse(1212, 641, 38, 10, 0, 0, Math.PI * 2); g.fill();

    // The headset: off the desk, up past the eyes, and on.
    const up = ease((t - LIFT) / (WORN - LIFT));
    if (up < 1) {
      const size = 0.95 + up ** 2 * 5;
      const wide = 78 * size * (1 + up * 0.8);
      const y = 742 - up * 330 + up ** 3 * 60;
      const reach = ease(t / LIFT);
      hand(800 - wide - 18 * size, y + 70 + (1 - reach) * 330, 1, 0.25, 0, 0.8);
      hand(800 + wide + 18 * size, y + 70 + (1 - reach) * 330, -1, 0.25, 0, 0.8);
      g.globalAlpha = 1 - ease((up - 0.8) / 0.2);
      g.strokeStyle = '#131c1b'; g.lineWidth = 17 * size;
      g.beginPath(); g.ellipse(800, y - 8 * size, wide, 84 * size, 0, Math.PI, Math.PI * 2); g.stroke();
      g.strokeStyle = 'rgba(150,235,220,0.22)'; g.lineWidth = 2.5 * size;
      g.beginPath(); g.ellipse(800, y - 15 * size, wide, 84 * size, 0, Math.PI, Math.PI * 2); g.stroke();
      cup(800 - wide, y, 1, size * 0.72);
      cup(800 + wide, y, -1, size * 0.72);
      g.globalAlpha = 1;
    }
    // Hands on the keys, and off them again on the way in.
    const typing = ease((t - WORN + 0.05) / 0.35) * (1 - ease(k * 2.2));
    if (typing > 0) {
      const tap = t > TYPE && t < GRANTED - 0.15 ? t : 0;
      const enter = t > GRANTED - 0.2 && t < GRANTED ? 9 : 0;
      hand(660 + Math.sin(t * 5) * (tap ? 7 : 1), 800 + (1 - typing) * 330, 1, 0.2, tap);
      hand(944 + Math.sin(t * 4.3 + 1) * (tap ? 7 : 1), 800 + (1 - typing) * 330 + enter, -1, 0.2, tap && tap + 0.4);
    }
    g.restore();

    // Wearing it: the edges of what you can see close in, and the microphone sits low on the left.
    const worn = ease((t - WORN + 0.25) / 0.35) * (1 - ease(k * 1.6));
    if (worn > 0) {
      g.globalAlpha = worn;
      for (const s of [-1, 1]) {
        const x = s < 0 ? 0 : W;
        const side = g.createLinearGradient(x, 0, x - s * W * 0.13, 0);
        side.addColorStop(0, '#000'); side.addColorStop(0.35, 'rgba(0,2,2,0.86)'); side.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = side; g.fillRect(s < 0 ? 0 : W * 0.87, 0, W * 0.13, H);
      }
      g.lineCap = 'round';
      g.strokeStyle = '#030606'; g.lineWidth = H * 0.017;
      g.beginPath(); g.moveTo(-20, H * 0.7); g.quadraticCurveTo(W * 0.07, H * 0.93, W * 0.2, H * 0.94); g.stroke();
      g.fillStyle = '#050909'; g.beginPath(); g.ellipse(W * 0.212, H * 0.938, H * 0.034, H * 0.024, -0.12, 0, Math.PI * 2); g.fill();
      g.strokeStyle = 'rgba(140,240,220,0.16)'; g.lineWidth = 2; g.stroke();
      g.globalAlpha = 1;
    }
    const shut = 1 - ease(t / 0.45);
    if (shut > 0) { g.fillStyle = `rgba(0,0,0,${shut})`; g.fillRect(0, 0, W, H); }
    hint.style.opacity = String(k ? 0 : 0.8);
    requestAnimationFrame(paint);
  };
  requestAnimationFrame(paint);

  return {
    note: (s) => { status = s; },
    close,
    enter: (canvas, go) => new Promise((resolve) => {
      if (gone) { go(); resolve(); return; }
      done = resolve;
      feed = canvas;
      begin = go;
    }),
  };
}
