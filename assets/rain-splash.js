/* 小家开屏：雨滴玻璃（WebGL）
   花图底图 → 8 秒：凝珠滑落、三滴落水、涟漪清雾 → 淡入真实首页
   依赖：assets/rain-base-art.js（window.RAIN_ART_BASE）
*/
(() => {
  'use strict';

  const boot = document.getElementById('boot');
  if (!boot) return;
  const stage = document.getElementById('rain-stage');
  const canvas = document.getElementById('rain-canvas');
  const fallLayer = document.getElementById('rain-fall');
  const skipBtn = document.getElementById('rain-skip');
  const fallback = document.getElementById('rain-fallback');
  const fallbackImg = document.getElementById('rain-fallback-img');

  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const DURATION = 8.0;
  const CLEAR = [6.30, 7.85];
  const LIGHT = [7.00, 7.90];

  const HEROES = [
    { land: 1.15, x: .33, y: .37, r: 15, size: 15, seed: 11, ripple: { rMax: 420, dur: 5.8 } },
    { land: 2.35, x: .69, y: .27, r: 14, size: 14, seed: 27, ripple: { rMax: 480, dur: 5.6 } },
    { land: 3.55, x: .57, y: .62, r: 17, size: 18, seed: 43, ripple: { rMax: 740, dur: 4.4 } }
  ];

  let started = false, finished = false, playing = false, raf = 0;
  let simT = 0, last = 0, acc = 0, spawnTimer = .8, rng = null;
  let drops = [], ripples = [], heroBeads = [], heroRings = [];

  let gl = null, program = null, loc = null;
  let texSharp, texBlur, texHeight, texWet, texNoise;
  let W = 412, H = 917, S = .75;
  let waterW = 309, waterH = 688;
  let heightCanvas, heightCtx, wetCanvas, wetCtx, trailCanvas, trailCtx;
  let dropSprites = [], trailSprite = null, wetSprite = null;

  const clamp01 = v => Math.min(1, Math.max(0, v));
  function smoothstep(a, b, x) {
    const t = clamp01((x - a) / (b - a));
    return t * t * (3 - 2 * t);
  }

  /* ───────── 退出 / 跳过 / 兜底 ───────── */
  function dismiss(quick) {
    if (finished) return;
    finished = true;
    playing = false;
    cancelAnimationFrame(raf);
    // 首页先从虚化开始，和花图一起对上焦
    document.body.classList.add('is-booting');
    void document.body.offsetWidth;
    requestAnimationFrame(() => {
      document.body.classList.remove('is-booting');
      boot.classList.add('rain-leave');
    });
    setTimeout(() => boot.remove(), (quick ? 300 : 460) + 30);
  }

  function showFallback(delay) {
    if (finished) return;
    const src = window.RAIN_ART_BASE && window.RAIN_ART_BASE.sharp;
    if (src && fallbackImg) {
      fallbackImg.src = src;
      boot.classList.add('is-fallback');
    }
    setTimeout(dismiss, delay);
  }

  skipBtn?.addEventListener('click', e => {
    e.stopPropagation();
    dismiss(true);
  });
  boot.addEventListener('click', () => {
    if (started && simT > .8) dismiss(true);
  });

  /* ───────── 着色器 ───────── */
  const VS = `
    attribute vec2 aPos;
    attribute vec2 aUv;
    varying vec2 vUv;
    void main(){
      vUv = aUv;
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;

  const FS = `
    #ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
    #else
    precision mediump float;
    #endif
    varying vec2 vUv;
    uniform sampler2D uSharp;
    uniform sampler2D uBlur;
    uniform sampler2D uHeight;
    uniform sampler2D uWet;
    uniform sampler2D uNoise;
    uniform vec2 uWaterTexel;
    uniform vec2 uRes;
    uniform float uTime;
    uniform float uClear;
    uniform float uLight;
    uniform float uNormal;
    uniform float uWaterFade;

    const vec3 LIGHT = normalize(vec3(-0.42, -0.70, 0.58));

    void main(){
      vec2 uv = vec2(vUv.x, 1.0 - vUv.y);

      float h  = texture2D(uHeight, uv).r;
      vec2 wd = uWaterTexel * 1.6;
      float hL = texture2D(uHeight, uv - vec2(wd.x, 0.0)).r;
      float hR = texture2D(uHeight, uv + vec2(wd.x, 0.0)).r;
      float hU = texture2D(uHeight, uv - vec2(0.0, wd.y)).r;
      float hD = texture2D(uHeight, uv + vec2(0.0, wd.y)).r;
      vec2 g = vec2(hR - hL, hD - hU);
      float wet = smoothstep(0.16, 0.55, texture2D(uWet, uv).r);
      float dropMask = smoothstep(0.018, 0.13, h);
      float aspect = uRes.x / uRes.y;

      // 雾面玻璃
      vec3 fog = texture2D(uBlur, uv).rgb;
      float n1 = texture2D(uNoise, uv * vec2(1.6, 1.6) + vec2(uTime * 0.003, 0.0)).r;
      float n2 = texture2D(uNoise, uv * vec2(4.6, 4.6) - vec2(0.0, uTime * 0.0045)).r;
      float mist = n1 * 0.68 + n2 * 0.32;
      fog = mix(fog, vec3(0.966, 0.973, 0.968), 0.36 + mist * 0.10);
      float lum = dot(fog, vec3(0.299, 0.587, 0.114));
      fog = mix(vec3(lum), fog, 0.56);
      fog += (mist - 0.5) * 0.065;

      // 水珠折射
      float wf = uWaterFade;
      vec2 off = g * vec2(1.0, aspect) * uNormal * wf * (0.55 + 0.45 * clamp(h * 2.0, 0.0, 1.0));
      vec2 ruv = uv + off;
      vec3 sharp;
      vec2 ca = g * vec2(1.0, aspect) * 0.0012 * wf;
      sharp.r = texture2D(uSharp, ruv + ca).r;
      sharp.g = texture2D(uSharp, ruv).g;
      sharp.b = texture2D(uSharp, ruv - ca).b;

      float wetF = wet * wf;
      float clear = clamp(max(uClear, wetF), 0.0, 1.0);
      vec3 col = mix(fog, sharp, clear);

      // 上亮下暗
      vec3 N = normalize(vec3(-g.x * 9.0, -g.y * 9.0, 1.0));
      float diff = max(dot(N, LIGHT), 0.0);
      vec3 V = vec3(0.0, 0.0, 1.0);
      vec3 Hh = normalize(LIGHT + V);
      float spec = pow(max(dot(N, Hh), 0.0), 36.0);
      float shadow = max(dot(N, -LIGHT), 0.0);
      float hemi = smoothstep(0.015, 0.18, h);
      float topLight = smoothstep(-0.05, 0.90, -N.y) * hemi;
      float bottomDark = smoothstep(-0.05, 0.90, N.y) * hemi;
      float gloss = pow(max(dot(N, Hh), 0.0), 11.0);

      col += spec * vec3(1.0, 0.985, 0.94) * 0.32 * wetF * dropMask * uLight;
      col += gloss * vec3(1.0, 0.992, 0.96) * 0.09 * wetF * dropMask * uLight;
      col += diff * vec3(0.95, 0.96, 0.92) * 0.018 * wetF * dropMask * uLight;
      col += topLight * vec3(1.0, 0.995, 0.96) * 0.26 * wetF * dropMask * uLight;
      col *= 1.0 - bottomDark * 0.40 * wetF * dropMask * uLight;
      col *= 1.0 - shadow * 0.08 * wetF * dropMask * uLight;

      vec2 q = uv * 2.0 - 1.0;
      col *= 1.0 - 0.055 * dot(q, q);
      gl_FragColor = vec4(col, 1.0);
    }
  `;

  function compile(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
    return sh;
  }

  function makeProgram() {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, VS));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    gl.useProgram(p);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      -1, -1, 0, 0, 1, -1, 1, 0, -1, 1, 0, 1, 1, 1, 1, 1
    ]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(p, 'aPos');
    const aUv = gl.getAttribLocation(p, 'aUv');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(aUv);
    gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 16, 8);
    return p;
  }

  function makeTexture() {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  function uploadImage(tex, img) {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
  }

  function makeNoise(seed) {
    const size = 256;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const x = c.getContext('2d');
    let s = seed >>> 0;
    const rnd = () => {
      s |= 0; s = s + 0x6D2B79F5 | 0;
      let t = Math.imul(s ^ s >>> 15, 1 | s);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
    x.fillStyle = '#101010';
    x.fillRect(0, 0, size, size);
    x.filter = 'blur(7px)';
    for (let i = 0; i < 90; i++) {
      const px = rnd() * size, py = rnd() * size;
      const rx = 8 + rnd() * 40, ry = 6 + rnd() * 26;
      const rot = rnd() * Math.PI, a = .06 + rnd() * .16;
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          x.fillStyle = 'rgba(255,255,255,' + a.toFixed(3) + ')';
          x.beginPath();
          x.ellipse(px + ox * size, py + oy * size, rx, ry, rot, 0, Math.PI * 2);
          x.fill();
        }
      }
    }
    x.filter = 'none';
    for (let i = 0; i < 6000; i++) {
      x.fillStyle = 'rgba(255,255,255,' + (rnd() * .05).toFixed(3) + ')';
      x.fillRect(rnd() * size, rnd() * size, 1, 1);
    }
    return c;
  }

  function makeDropSprite(seed, lobes) {
    const size = 128;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const x = c.getContext('2d');
    let s = seed >>> 0;
    const rnd = () => {
      s |= 0; s = s + 0x6D2B79F5 | 0;
      let t = Math.imul(s ^ s >>> 15, 1 | s);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
    const p1 = rnd() * 6.283, p2 = rnd() * 6.283, p3 = rnd() * 6.283;
    const base = 45;
    const img = x.createImageData(size, size);
    for (let yy = 0; yy < size; yy++) {
      for (let xx = 0; xx < size; xx++) {
        const dx = xx - 64, dy = yy - 64;
        const d = Math.hypot(dx, dy);
        const a = Math.atan2(dy, dx);
        const R = base * (1
          + (lobes ? .026 : .004) * Math.sin(lobes * a + p1)
          + (lobes ? .014 : .003) * Math.sin((lobes + 2) * a + p2)
          + .007 * Math.sin(8 * a + p3));
        if (d >= R) continue;
        const u = d / R;
        const h = 1 - u * u;
        const idx = (yy * size + xx) * 4;
        img.data[idx] = 255;
        img.data[idx + 1] = 255;
        img.data[idx + 2] = 255;
        img.data[idx + 3] = Math.round(h * 255);
      }
    }
    x.putImageData(img, 0, 0);
    return c;
  }

  function makeTrailSprite() {
    const size = 64;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const x = c.getContext('2d');
    const img = x.createImageData(size, size);
    for (let yy = 0; yy < size; yy++) {
      for (let xx = 0; xx < size; xx++) {
        const d = Math.hypot(xx - 32, yy - 32);
        const a = d <= 31 ? (d < 25 ? 1 : (31 - d) / 6) : 0;
        const idx = (yy * size + xx) * 4;
        img.data[idx] = 255;
        img.data[idx + 1] = 255;
        img.data[idx + 2] = 255;
        img.data[idx + 3] = Math.round(Math.max(0, a) * 255);
      }
    }
    x.putImageData(img, 0, 0);
    return c;
  }

  /* ───────── 模拟 ───────── */
  function seeded(seed) {
    let s = seed >>> 0;
    return () => {
      s |= 0; s = s + 0x6D2B79F5 | 0;
      let t = Math.imul(s ^ s >>> 15, 1 | s);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  function addAmbient(rnd, r, x, y, birth, slideAt) {
    return {
      x, y, r,
      birth,
      state: slideAt ? 'slide' : 'static',
      slideAt: slideAt || 0,
      stickUntil: slideAt || 0,
      goUntil: slideAt ? 1e9 : 0,
      speed: slideAt ? 22 + r * 13 + rnd() * 32 : 0,
      vx: (rnd() - .5) * 7,
      wander: 3 + rnd() * 6,
      seed: rnd() * 100,
      travel: 0,
      nextDab: 1 + rnd() * 2,
      stretch: .9 + rnd() * .45,
      angle: rnd() * Math.PI,
      sprite: r < 3.2 ? 0 : 1 + Math.floor(rnd() * 2),
      dead: false
    };
  }

  function resetSim() {
    rng = seeded(0xBEEF01);
    simT = 0;
    drops = [];
    ripples = [];
    spawnTimer = .85;
    HEROES.forEach(h => { h.added = false; });
    if (trailCtx) {
      trailCtx.setTransform(1, 0, 0, 1, 0, 0);
      trailCtx.clearRect(0, 0, waterW, waterH);
    }

    for (let i = 0; i < 52; i++) {
      const t = rng();
      const r = t < .48 ? .7 + rng() * 1.3
        : t < .78 ? 2.0 + rng() * 1.8
        : t < .93 ? 3.8 + rng() * 1.6
        : 5.4 + rng() * 1.6;
      let x, y, tries = 0;
      do {
        x = 8 + rng() * (W - 16);
        y = 10 + rng() * (H - 20);
        tries++;
      } while (tries < 8 && drops.some(d => Math.hypot(d.x - x, d.y - y) < (d.r + r) * .8));
      const start = .55 + rng() * .75;
      drops.push(addAmbient(rng, r, x, y, .25 + rng() * .9, start));
    }
  }

  function spawnAmbient() {
    const r = rng() < .7 ? .7 + rng() * 1.4 : 2.2 + rng() * 1.6;
    const x = 8 + rng() * (W - 16);
    const y = 8 + rng() * (H - 16);
    drops.push(addAmbient(rng, r, x, y, simT, simT + .15 + rng() * .4));
  }

  function addTrail(d) {
    const rr = Math.max(1.1, d.r * .42) * S;
    const cx = d.x * S, cy = d.y * S;
    trailCtx.save();
    trailCtx.globalCompositeOperation = 'lighter';
    trailCtx.globalAlpha = .38;
    trailCtx.drawImage(trailSprite, cx - rr, cy - rr, rr * 2, rr * 2);
    trailCtx.restore();

    for (const o of drops) {
      if (o === d || o.dead || o.birth > simT) continue;
      if (o.r >= Math.min(4.6, d.r * .62)) continue;
      if (Math.hypot(o.x - d.x, o.y - d.y) < rr / S + o.r + 3.5) o.dead = true;
    }
  }

  function mergePair(a, b) {
    const ma = a.r * a.r, mb = b.r * b.r, m = ma + mb;
    const nr = Math.min(36, Math.sqrt(m));
    const nx = (a.x * ma + b.x * mb) / m;
    const ny = (a.y * ma + b.y * mb) / m;
    const nvx = (a.vx * ma + b.vx * mb) / m;
    const nspeed = a.state === 'slide' || b.state === 'slide'
      ? Math.max(a.speed || 0, b.speed || 0)
      : 0;
    const keep = ma >= mb ? a : b;
    const dead = ma >= mb ? b : a;
    keep.x = nx; keep.y = ny; keep.r = nr;
    keep.vx = nvx; keep.speed = nspeed;
    keep.state = (a.state === 'slide' || b.state === 'slide') ? 'slide' : 'static';
    keep.birth = Math.min(a.birth, b.birth);
    keep.dead = false;
    if (keep.state === 'slide' && !keep.slideAt) keep.slideAt = simT;
    dead.dead = true;
  }

  function step(dt) {
    simT += dt;

    for (const h of HEROES) {
      if (!h.added && simT >= h.land) {
        h.added = true;
        ripples.push({
          x: h.x * W, y: h.y * H,
          t0: h.land,
          rMax: h.ripple.rMax,
          dur: h.ripple.dur,
          seed: h.seed
        });
      }
    }

    if (simT < 5.6 && drops.length < 68) {
      spawnTimer -= dt;
      if (spawnTimer <= 0) {
        spawnAmbient();
        spawnTimer = .7 + rng() * 1.2;
      }
    }

    for (const d of drops) {
      if (d.dead || d.birth > simT) continue;
      if (d.slideAt && d.state !== 'slide' && simT >= d.slideAt) {
        d.state = 'slide';
        d.stickUntil = d.slideAt;
        d.goUntil = d.slideAt + .6 + rng() * .6;
      }
      if (d.state !== 'slide') continue;
      if (simT < (d.stickUntil || 0)) continue;
      if (simT > (d.goUntil || 0)) {
        d.stickUntil = simT + .12 + rng() * .38;
        d.goUntil = d.stickUntil + .45 + rng() * .75;
        continue;
      }
      const nx = d.x + (d.vx + Math.sin(simT * 1.25 + d.seed) * d.wander) * dt;
      const ny = d.y + d.speed * dt;
      const moved = Math.hypot(nx - d.x, ny - d.y);
      d.x = Math.max(6, Math.min(W - 6, nx));
      d.y = ny;
      d.travel += moved;
      if (d.travel > d.nextDab) {
        d.nextDab += 2.4 + rng() * 3.4;
        if (rng() > .18) addTrail(d);
      }
      if (d.y > H + d.r + 10) d.dead = true;
    }

    for (let i = 0; i < drops.length; i++) {
      const a = drops[i];
      if (a.dead || a.birth > simT) continue;
      for (let j = i + 1; j < drops.length; j++) {
        const b = drops[j];
        if (b.dead || b.birth > simT) continue;
        const dx = a.x - b.x, dy = a.y - b.y;
        const min = (a.r + b.r) * .88;
        if (dx * dx + dy * dy < min * min) mergePair(a, b);
      }
    }

    if ((step.n = (step.n || 0) + 1) % 20 === 0) {
      drops = drops.filter(d => !d.dead);
    }
  }

  /* ───────── 画高度 / 湿区 ───────── */
  function drawDrop(ctx, d) {
    if (d.dead || d.birth > simT) return;
    const grow = Math.min(1, (simT - d.birth) / .28);
    const rr = Math.max(.55, d.r * S * (.45 + .55 * grow));
    const size = rr * 2.6;
    const sprite = dropSprites[d.sprite % dropSprites.length];
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.translate(d.x * S, d.y * S);
    ctx.rotate(d.angle);
    ctx.scale(1, d.stretch);
    ctx.globalAlpha = .95;
    ctx.drawImage(sprite, -size / 2, -size / 2, size, size);
    ctx.restore();
  }

  function drawWetDisk(ctx, d) {
    if (d.dead || d.birth > simT) return;
    const grow = Math.min(1, (simT - d.birth) / .28);
    const rr = Math.max(.6, d.r * S * 1.08 * (.45 + .55 * grow));
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = .92;
    ctx.translate(d.x * S, d.y * S);
    ctx.drawImage(wetSprite, -rr, -rr, rr * 2, rr * 2);
    ctx.restore();
  }

  function ripplePath(ctx, cx, cy, R, seed, time, wob) {
    const N = 84;
    ctx.beginPath();
    for (let i = 0; i <= N; i++) {
      const a = i / N * Math.PI * 2;
      const k = 1 + wob * (
        .050 * Math.sin(7 * a + seed + time * .22) +
        .028 * Math.sin(11 * a - seed * .6 - time * .16) +
        .013 * Math.sin(17 * a + seed * 1.3)
      );
      const rr = R * k;
      const x = cx + Math.cos(a) * rr;
      const y = cy + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }

  function drawRipples() {
    for (const rp of ripples) {
      if (simT < rp.t0) continue;
      const p = Math.min(1, (simT - rp.t0) / rp.dur);
      const cx = rp.x * S, cy = rp.y * S;
      const R = (8 + rp.rMax * p) * S;

      wetCtx.save();
      wetCtx.globalCompositeOperation = 'lighter';
      wetCtx.filter = 'blur(' + (5 * S).toFixed(2) + 'px)';
      const grad = wetCtx.createRadialGradient(cx, cy, R * .55, cx, cy, R);
      grad.addColorStop(0, 'rgba(255,255,255,.92)');
      grad.addColorStop(.62, 'rgba(255,255,255,.86)');
      grad.addColorStop(.82, 'rgba(255,255,255,.62)');
      grad.addColorStop(.94, 'rgba(255,255,255,.34)');
      grad.addColorStop(1, 'rgba(255,255,255,.12)');
      wetCtx.fillStyle = grad;
      ripplePath(wetCtx, cx, cy, R, rp.seed, simT, 1.0);
      wetCtx.fill();
      wetCtx.restore();

      if (p < 1) {
        const fade = Math.max(0, 1 - p * .65);
        heightCtx.save();
        heightCtx.globalCompositeOperation = 'lighter';
        heightCtx.filter = 'blur(' + (1.8 * S).toFixed(2) + 'px)';
        [[0, 2.4, .20], [16, 1.9, .13], [32, 1.5, .08], [50, 1.1, .05], [70, .8, .03]].forEach(([off, w, a]) => {
          const rr = R - off * S;
          if (rr < 9 * S) return;
          heightCtx.strokeStyle = 'rgba(255,255,255,' + (a * fade).toFixed(3) + ')';
          heightCtx.lineWidth = w * S;
          ripplePath(heightCtx, cx, cy, rr, rp.seed, simT, .8);
          heightCtx.stroke();
        });
        heightCtx.restore();
      }
    }
  }

  function drawWater() {
    if (!heightCtx) return;
    heightCtx.setTransform(1, 0, 0, 1, 0, 0);
    heightCtx.globalCompositeOperation = 'source-over';
    heightCtx.fillStyle = '#000';
    heightCtx.fillRect(0, 0, waterW, waterH);
    heightCtx.globalCompositeOperation = 'lighter';
    for (const d of drops) drawDrop(heightCtx, d);

    wetCtx.setTransform(1, 0, 0, 1, 0, 0);
    wetCtx.globalCompositeOperation = 'source-over';
    wetCtx.fillStyle = '#000';
    wetCtx.fillRect(0, 0, waterW, waterH);
    drawRipples();
    wetCtx.globalCompositeOperation = 'lighter';
    wetCtx.drawImage(trailCanvas, 0, 0);
    for (const d of drops) drawWetDisk(wetCtx, d);

    gl.bindTexture(gl.TEXTURE_2D, texHeight);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, heightCanvas);
    gl.bindTexture(gl.TEXTURE_2D, texWet);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, wetCanvas);
  }

  function render() {
    gl.useProgram(program);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texSharp); gl.uniform1i(loc.uSharp, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, texBlur); gl.uniform1i(loc.uBlur, 1);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, texHeight); gl.uniform1i(loc.uHeight, 2);
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, texWet); gl.uniform1i(loc.uWet, 3);
    gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, texNoise); gl.uniform1i(loc.uNoise, 4);
    gl.uniform2f(loc.uWaterTexel, 1 / waterW, 1 / waterH);
    gl.uniform2f(loc.uRes, W, H);
    gl.uniform1f(loc.uTime, simT);
    gl.uniform1f(loc.uClear, smoothstep(CLEAR[0], CLEAR[1], simT));
    gl.uniform1f(loc.uLight, 1 - smoothstep(LIGHT[0], LIGHT[1], simT));
    gl.uniform1f(loc.uNormal, .16);
    gl.uniform1f(loc.uWaterFade, 1 - smoothstep(LIGHT[0], LIGHT[1], simT));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  function updateFallVisuals() {
    for (let i = 0; i < HEROES.length; i++) {
      const h = HEROES[i];
      const bead = heroBeads[i];
      const ring = heroRings[i];
      if (!bead || !ring) continue;
      const start = h.land - .45;
      if (simT >= start && simT < h.land) {
        const p = (simT - start) / .45;
        const y = -42 + (h.y * H + 42) * p * p;
        bead.style.opacity = '1';
        bead.style.setProperty('--streak', '1');
        bead.style.transform = 'translate3d(' + (h.x * W).toFixed(1) + 'px,' + y.toFixed(1) + 'px,0) translate(-50%,-50%) scale(.9,1.18)';
      } else {
        bead.style.opacity = '0';
        bead.style.setProperty('--streak', '0');
      }
      const q = (simT - h.land) / .7;
      if (q >= 0 && q < 1) {
        const size = 12 + 92 * (1 - Math.pow(1 - q, 3));
        ring.style.width = size + 'px';
        ring.style.height = size + 'px';
        ring.style.opacity = ((1 - q) * .55).toFixed(3);
        ring.style.transform = 'translate3d(' + (h.x * W) + 'px,' + (h.y * H) + 'px,0) translate(-50%,-50%)';
      } else {
        ring.style.opacity = '0';
      }
    }
  }

  function layout() {
    W = stage.clientWidth;
    H = stage.clientHeight;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    gl.viewport(0, 0, canvas.width, canvas.height);
    S = .75;
    waterW = Math.round(W * S);
    waterH = Math.round(H * S);
    heightCanvas = document.createElement('canvas');
    heightCanvas.width = waterW; heightCanvas.height = waterH;
    heightCtx = heightCanvas.getContext('2d');
    wetCanvas = document.createElement('canvas');
    wetCanvas.width = waterW; wetCanvas.height = waterH;
    wetCtx = wetCanvas.getContext('2d');
    trailCanvas = document.createElement('canvas');
    trailCanvas.width = waterW; trailCanvas.height = waterH;
    trailCtx = trailCanvas.getContext('2d');
  }

  function makeHeroVisuals() {
    fallLayer.innerHTML = '';
    heroBeads = [];
    heroRings = [];
    HEROES.forEach(h => {
      const bead = document.createElement('div');
      bead.className = 'rain-bead';
      bead.style.width = (h.size * .82) + 'px';
      bead.style.height = h.size + 'px';
      bead.style.opacity = '0';
      fallLayer.appendChild(bead);
      heroBeads.push(bead);

      const ring = document.createElement('div');
      ring.className = 'rain-ring';
      fallLayer.appendChild(ring);
      heroRings.push(ring);
    });
  }

  function play() {
    resetSim();
    drawWater();
    render();
    updateFallVisuals();
    last = performance.now();
    acc = 0;
    playing = true;
  }

  function tick(now) {
    raf = requestAnimationFrame(tick);
    if (!playing) return;
    const dt = Math.min(.05, (now - last) / 1000);
    last = now;
    acc += dt;
    let guard = 0;
    while (acc >= 1 / 60 && guard++ < 5) {
      step(1 / 60);
      acc -= 1 / 60;
    }
    if (simT >= DURATION) {
      simT = DURATION;
      playing = false;
      drawWater();
      render();
      updateFallVisuals();
      setTimeout(() => dismiss(false), 240);
      return;
    }
    drawWater();
    render();
    updateFallVisuals();
  }

  function initRain(images) {
    program = makeProgram();
    loc = {
      uSharp: gl.getUniformLocation(program, 'uSharp'),
      uBlur: gl.getUniformLocation(program, 'uBlur'),
      uHeight: gl.getUniformLocation(program, 'uHeight'),
      uWet: gl.getUniformLocation(program, 'uWet'),
      uNoise: gl.getUniformLocation(program, 'uNoise'),
      uWaterTexel: gl.getUniformLocation(program, 'uWaterTexel'),
      uRes: gl.getUniformLocation(program, 'uRes'),
      uTime: gl.getUniformLocation(program, 'uTime'),
      uClear: gl.getUniformLocation(program, 'uClear'),
      uLight: gl.getUniformLocation(program, 'uLight'),
      uNormal: gl.getUniformLocation(program, 'uNormal'),
      uWaterFade: gl.getUniformLocation(program, 'uWaterFade')
    };
    texSharp = makeTexture();
    texBlur = makeTexture();
    texHeight = makeTexture();
    texWet = makeTexture();
    texNoise = makeTexture();
    uploadImage(texSharp, images.sharp);
    uploadImage(texBlur, images.blur);
    gl.bindTexture(gl.TEXTURE_2D, texNoise);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, makeNoise(7));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);

    dropSprites = [
      makeDropSprite(3, 0),
      makeDropSprite(11, 3),
      makeDropSprite(29, 5),
      makeDropSprite(47, 7)
    ];
    trailSprite = makeTrailSprite();
    wetSprite = makeTrailSprite();

    layout();
    makeHeroVisuals();
    play();
    raf = requestAnimationFrame(tick);
  }

  window.startRainSplash = function () {
    if (started) return;
    started = true;

    if (reduceMotion) {
      boot.remove();
      return;
    }

    try {
      const key = 'juanjuan:rain-splash-seen';
      if (sessionStorage.getItem(key)) {
        boot.remove();
        return;
      }
      sessionStorage.setItem(key, '1');
    } catch {
      // The intro still works when browser storage is disabled.
    }

    try {
      gl = canvas.getContext('webgl', { alpha: false, antialias: false, premultipliedAlpha: false });
    } catch (e) {
      gl = null;
    }
    if (!gl) {
      showFallback(1400);
      return;
    }

    const base = window.RAIN_ART_BASE;
    if (!base || !base.sharp || !base.blur) {
      showFallback(1400);
      return;
    }

    const images = {};
    let loaded = 0;
    const fail = () => showFallback(1400);
    ['sharp', 'blur'].forEach(key => {
      const img = new Image();
      img.onload = () => {
        if (finished) return;
        loaded++;
        if (loaded === 2) {
          try { initRain(images); }
          catch (err) { console.error(err); showFallback(1600); }
        }
      };
      img.onerror = fail;
      img.src = base[key];
      images[key] = img;
    });
  };
})();
