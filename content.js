// ==UserScript==
// @name         Galaxy Bowling _1
// @namespace    galaxy-bowling
// @version      0.5.4
// @description  Боулинг: выбор шаров и призов, контроль добивания
// @match        https://galaxy.mobstudio.ru/web/*
// @run-at       document-start
// @grant        none
// @noframes
// ==/UserScript==

(() => {
  'use strict';
  if (window.GalaxyBowling) return;

  // 22.12.2026, Bowling*30. ID из UI_SEND_USER_ACTION трёх пунктов меню.
  // Координаты, слои и сигналы из VIEW_SCRIPT/ADD_VIEW этой же сессии.
  // ID планеты и ник определяются заново. Картинки сверены с server_pics/bw.
  const build = {
    script: 'app.53a039abe21773fe7f99.js',
    server: 'wss://cs.mobstudio.ru:6672',
    channel: /^Bowling\*\d+$/i,
    actions: {
      green: { id: 4461, name: 'Зелёный', en: 'Green' },
      red: { id: 4462, name: 'Красный', en: 'Red' },
      electric: { id: 5570, name: 'Электрический', en: 'Electric' }
    },
    light: /^ADD_VIEW 0 ([1-9]\d*) 9 1;bw\/(lg|lr);0;50;33 -1000$/,
    action: /^ACTION ([1-9]\d*) ([1-9]\d*) :(.+) (?:бросает (Зелёный|Красный|Электрический) шар|rolls (Green|Red|Electric) Bowling Ball)$/u,
    scene: /^VIEW_SCRIPT \d+ ([1-9]\d*) :\{([^}]+)\}/,
    x: [-50, -25, 0, 25, 50],
    spawnY: 86,
    prizeLayer: '-8',
    pinLayer: '-9',
    image: '/server_pics/bw/',
    prizes: {
      18173: 'Серебряное кольцо', 7704: 'Огненное ядро', 7763: 'Зелёный шар',
      7764: 'Красный шар', 10781: 'Отмычка', 6015: 'Золотая звезда',
      6000: 'Серебряная звезда',
      cl_pin: 'Коллекция', s_pin: 'Сюрприз (?)', 22793: 'Влюблённая капибара'
    }
  };

  function round() {
    return {
      target: null, pins: Array(5).fill(null), synced: false, green: false,
      actor: null, turn: 'wait', sent: null, firstBall: null, ownThrows: 0,
      collecting: false, rolled: false, pendingRepeat: false, won: Object.create(null),
      awards: Object.create(null), rewardBalls: [],
      stock: { green: null, red: null, electric: null }
    };
  }

  function countThrow(g, ball) {
    g.ownThrows++;
    g.rewardBalls.push(ball);
    if (g.stock[ball] !== null) g.stock[ball] = Math.max(0, g.stock[ball] - 1);
  }

  function readAward(g, line, nick, seen = new Set()) {
    if (!nick || !g.rewardBalls.length) return false;
    const prefix = `:adv PRIVMSG ${g.target} 1 :${nick} `;
    let ball = null, start = null;
    for (const candidate of g.rewardBalls) {
      const info = build.actions[candidate];
      if (!info) continue;
      const en = prefix + `rolls ${info.en} Bowling Ball and wins`;
      const ru = prefix + `бросает ${info.name} шар и выигрывает`;
      start = [en, ru].find(s => line.startsWith(s + ' ') || line.startsWith(s + ':'));
      if (start) { ball = candidate; break; }
    }
    if (!ball || seen.has(line)) return false;
    const prizes = line.slice(start.length).replace(/^\s*(?:\d+\s+(?:prizes?|приз[а-я]*))?\s*:?\s*/i, '')
      .replace(/\s*\((?:приз|reward|prize)[^)]*удваива[^)]*\)$/i, '');
    if (!prizes) return false;
    seen.add(line);
    g.rewardBalls.splice(g.rewardBalls.indexOf(ball), 1);
    for (const item of prizes.split(/\s*,\s*/)) {
      const m = /^(.+?)(?:\s+[xх×](\d+))?$/i.exec(item.trim());
      if (!m) continue;
      const name = m[1], n = Number(m[2] || 1);
      if (!Number.isSafeInteger(n) || n < 1) continue;
      g.awards[name] = (g.awards[name] || 0) + n;
      for (const [id, b] of Object.entries(build.actions)) {
        if (g.stock[id] !== null && (name === b.name + ' шар' || name === b.en + ' Bowling Ball')) g.stock[id] += n;
      }
    }
    return true;
  }

  function knockDown(g, index) {
    const id = g.pins[index];
    if (!id) return;
    g.pins[index] = null;
    if (g.collecting) {
      if (g.pendingRepeat) countThrow(g, g.firstBall);
      g.pendingRepeat = false;
      g.won[id] = (g.won[id] || 0) + 1;
    } else if (g.turn === 'follow') {
      // После первого броска падение кегли обновляет остаток, но не сбрасывает
      // режим добивания. Выбор шара выполняется после обновления расстановки.
      g.sent = null;
    } else if (g.turn !== 'loading') {
      // Кегля упала вне добивания и без подтверждения: ждём новую расстановку.
      g.sent = null;
      g.turn = 'wait';
    }
  }

  function parseScene(g, data) {
    // У падающей расстановки каждый значок проходит высоту 86 ровно один раз.
    // При попадании значок поднимается с нуля, а сама кегля сменяется bw/f.
    for (const view of data.split(' ')) {
      const fields = view.split(';');
      const count = Number(fields[3]);
      if (fields[1] !== '2' || !Number.isInteger(count) || count < 1 ||
          count > 100 || fields.length !== 7 + 4 * count) continue;
      const layer = fields.at(-1);
      if (layer === '-1' && g.collecting && /^bw\/[gre]\d+$/.test(fields[4]) && fields[5] === '120') {
        g.rolled = true;
        if (g.pendingRepeat) countThrow(g, g.firstBall);
        g.pendingRepeat = false;
      }
      if (layer !== build.prizeLayer && layer !== build.pinLayer) continue;
      let pin = -1;
      for (let i = 4; i < 4 + 4 * count; i += 4) {
        const img = fields[i];
        const x = build.x.indexOf(Number(fields[i + 1]));
        const y = Number(fields[i + 2]);
        if (layer === build.pinLayer) {
          if (y === 0 && x !== -1 && /^bw\/p[es]?$/.test(img)) pin = x;
          if (img === 'bw/f' && pin !== -1) knockDown(g, pin);
        } else if (x !== -1 && y === build.spawnY && /^bw\/[a-z0-9_]{1,32}$/.test(img)) {
          if (x === 0) {
            // Повтор уже полученной расстановки не отменяет ожидание ответа на заявку.
            if (g.sent) continue;
            g.pins.fill(null);
            g.synced = g.green = g.collecting = g.pendingRepeat = g.rolled = false;
            g.sent = g.firstBall = null;
            g.turn = 'loading';
          }
          if (g.turn !== 'loading') continue;
          g.pins[x] = img.slice(3);
          if (x === 4 && g.turn === 'loading' && g.pins.every(Boolean)) {
            g.synced = true;
            g.turn = 'first';
          }
        } else if (x !== -1 && y === 5 &&
            ((i >= 8 && fields[i - 2] === '0') ||
             (i === 4 && count > 1 && fields[i + 4] === img && fields[i + 6] === '10'))) {
          // Первый шаг подъёма 0 → 5 иногда разделён границей VIEW_SCRIPT.
          knockDown(g, x);
        }
      }
    }
  }

  function receive(g, line, nick) {
    expireRequest();
    const light = build.light.exec(line);
    if (light && (!g.target || g.target === light[1])) {
      g.target = light[1];
      g.green = light[2] === 'lg';
      if (g.green && (g.rolled || !g.pins.every(Boolean))) g.collecting = g.pendingRepeat = false;
      return true;
    }
    const scene = line.includes('bw/') && build.scene.exec(line);
    if (scene && (!g.target || g.target === scene[1])) {
      g.target = scene[1];
      g.green = false;
      parseScene(g, scene[2]);
      return true;
    }
    const action = build.action.exec(line);
    if (!g.target || !line.startsWith(`ACTION ${g.target} `)) return false;
    // Galaxy сначала сообщает о заявке, затем называет выбранного игрока.
    if (!action && / (?:prepares to roll |(?:при)?готов[а-яё]*ся .*шар)/i.test(line)) return false;
    const ball = g.sent;
    g.green = false;
    g.sent = null;
    const mine = action && nick && action[3] === nick && (!g.actor || g.actor === action[2]);
    const matches = id => mine && id && (build.actions[id].name === action[4] || build.actions[id].en === action[5]);
    if (g.pendingRepeat && matches(g.firstBall)) return true;
    g.collecting = g.pendingRepeat = g.rolled = false;
    if (matches(ball) && g.synced &&
        (g.turn === 'first' || g.turn === 'follow')) {
      g.actor = action[2];
      g.collecting = true;
      // У ACTION нет номера броска. Повтор тем же шаром подтверждает анимация шара или попадание.
      g.pendingRepeat = g.turn === 'follow' && ball === g.firstBall;
      if (!g.pendingRepeat) countThrow(g, ball);
      if (g.turn === 'first') {
        g.firstBall = ball;
        g.turn = 'follow';
        return true;
      }
    }
    // Чужой, неподтверждённый или уже второй бросок закрывает расстановку.
    g.turn = 'wait';
    return true;
  }

  function choice(g, cfg) {
    if (!g.target || !g.synced || !g.green || g.sent) return null;
    const remaining = g.pins.filter(Boolean).length;

    if (g.turn === 'follow') {
      if (remaining === 0) return null;

      // Нулевой результат первого броска: отдельный выбранный шар, если настройка включена.
      if (remaining === 5 && cfg.zero) return cfg.zeroBall;

      // Включительный порог: любое количество кеглей, равное порогу или меньше,
      // всегда добивается обычным шаром (выбранным в настройке «Добивание»).
      const limit = Math.max(1, Math.min(5, Number(cfg.limit) || 1));
      if (remaining <= limit) {
        if (cfg.second === 'none') return null;
        return cfg.mixed ? cfg.second : g.firstBall;
      }

      // Только если осталось БОЛЬШЕ порога — дополнительный шар или пропуск.
      if (cfg.second === 'none') return null;
      return cfg.extra ? cfg.extraBall : null;
    }

    if (g.turn !== 'first' || remaining !== 5) return null;
    if (cfg.prizes.length && !g.pins.some(id => id && cfg.prizes.includes(id))) return null;
    return cfg.first;
  }

  // Browser
  const key = 'galaxy-bowling-v1';
  const panelKey = 'galaxy-bowling-panel';
  const touchPointer = window.matchMedia('(pointer: coarse)');
  const defaults = { first: 'green', second: 'red', mixed: false, limit: 3, extra: false, extraBall: 'green',
    zero: false, zeroBall: 'red',
    prizes: [], autoClose: false, autoCaptcha: true, captchaPollMs: 500 };
  const validImage = id => typeof id === 'string' && /^[a-z0-9_]{1,32}$/.test(id);
  const hidden = new Set(['nice', 'luxary']);
  const known = new Set(['18173', '7704', 's_pin', 'cl_pin', '7763', '6000', '6015']);
  let cfg = defaults;
  try {
    const data = JSON.parse(localStorage.getItem(key));
    if (data && Object.hasOwn(build.actions, data.first) && (data.second === 'none' || Object.hasOwn(build.actions, data.second)) &&
        Array.isArray(data.prizes) && data.prizes.every(validImage)) {
      cfg = { first: data.first, second: data.second, mixed: data.mixed === true,
        limit: [1,2,3,4,5].includes(data.limit) ? data.limit : defaults.limit,
        extra: data.extra === true && Object.hasOwn(build.actions, data.extraBall),
        extraBall: Object.hasOwn(build.actions, data.extraBall) ? data.extraBall : defaults.extraBall,
        zero: data.zero === true && Object.hasOwn(build.actions, data.zeroBall),
        zeroBall: Object.hasOwn(build.actions, data.zeroBall) ? data.zeroBall : defaults.zeroBall,
        autoClose: data.autoClose === true, autoCaptcha: data.autoCaptcha !== false,
        captchaPollMs: Math.max(200, Number(data.captchaPollMs) || 500),
        prizes: data.prizes.filter(id => !hidden.has(id)) };
      for (const id of [...cfg.prizes, ...(data.known || [])]) if (validImage(id) && !hidden.has(id)) known.add(id);
    }
  } catch { /* Хранилище может быть отключено. */ }

  let game = round(), ws = null, lane = '', player = '', running = false;
  let root, lastRequest = 0, note = '', timer, clampPosition;
  const REQUEST_TIMEOUT = 15000;

  // Просроченная заявка закрывает расстановку и не может открыть добивание позже.
  function expireRequest() {
    if (!game.sent || Date.now() - lastRequest <= REQUEST_TIMEOUT) return false;
    game.sent = null;
    game.turn = 'wait';
    game.green = false;
    return true;
  }
  const nativeSend = WebSocket.prototype.send;
  const $ = sel => root.querySelector(sel);
  const room = () => document.querySelector('.channel .app-bar__title')?.textContent.trim() || '';
  const nick = () => document.querySelector('.drawer__current-user__nick')?.textContent.trim() || '';
  const supported = () => [...document.scripts].some(s => s.src.split('?')[0].endsWith('/' + build.script));
  const label = id => Object.hasOwn(build.prizes, id) ? build.prizes[id] : `Значок ${id}`;
  const image = id => `${build.image}${id}_.png`;

  // Одно и то же открытое окно не должно возвращать уже потраченный шар.
  let stockSnapshots = new WeakMap();
  function syncStock() {
    if (!lane) return;
    for (const el of document.querySelectorAll('iframe,.mdc-dialog--open')) {
      if (!el.offsetWidth) continue;
      const source = el.tagName === 'IFRAME' ? el.contentDocument?.body : el;
      if (!source) continue;
      const counts = {};
      for (const item of source.querySelectorAll('.ch_games_count_item')) {
        const icon = item.querySelector('img');
        const code = /\/b_([gre])ball_1_\d+\.png(?:\?|$)/.exec(icon?.dataset.src || icon?.src || '')?.[1];
        const n = item.querySelector('.ch_games_count')?.textContent.trim();
        if (code && /^\d{1,8}$/.test(n)) counts[{g:'green',r:'red',e:'electric'}[code]] = Number(n);
      }
      if (Object.keys(counts).length !== 3) continue;
      const snapshot = JSON.stringify(counts);
      if (stockSnapshots.get(source) !== snapshot) {
        stockSnapshots.set(source, snapshot);
        game.stock = counts;
      }
      return;
    }
  }

  function stop(message = 'Остановлено') {
    running = false;
    note = message;
    render();
  }

  function reset(reason) {
    game = round();
    stockSnapshots = new WeakMap();
    lane = player = '';
    lastRequest = 0;
    stop(reason);
  }

  function syncRoom() {
    const current = room(), name = nick();
    if (lane && current && ((current !== lane) || (name && name !== player))) reset('Планета или игрок изменились');
    if (!lane && build.channel.test(current) && name) {
      lane = current;
      player = name;
    }
    return !!lane;
  }

  // ============================================================ CAPTCHA SOLVER
  // Авто-решение IconCaptcha (galaxy.mobstudio.ru) кликом по ЖИВОМУ виджету в
  // iframe page_action=captcha. Кликаем сам виджет, поэтому widgetId/challengeId
  // остаются синхронными с сервером, а после успеха Vue-обёртка сама шлёт
  // captcha_close и закрывает оверлей.
  //
  // Лёгкий алгоритм (работает на телефоне, без каталога иконок):
  //   1. читаем canvas челленджа через getImageData;
  //   2. режем на ячейки проекциями по прозрачным столбцам/строкам;
  //   3. каждая ячейка -> ПОЛЯРНЫЙ отпечаток 8x16 (радиус x угол, alpha-
  //      взвешенная серая, билинейная выборка + сглаживание по углу)
  //      + средний цвет непрозрачных пикселей;
  //   4. группировка: ячейки сливаются, если близки И по форме (полярный
  //      отпечаток с циклическими сдвигами и зеркалом — инвариантен к
  //      ПОВОРОТУ иконок, который IconCaptcha применяет случайно!), И по
  //      цвету. Пороги: форма < 10, цвет < 15. Картезианский отпечаток
  //      не годился: повёрнутая иконка выглядела как другая (реальный
  //      челлендж «4 лейки под разными углами + компас» разваливался);
  //   5. клик по группе-минимуму («меньше всего») или группе-максимуму
  //      («больше всего») — режим определяется текстом вопроса.
  //
  // Координаты клика маппятся через getBoundingClientRect selection-элемента и
  // масштаб selRect/canvas, поэтому корректно работают при любом масштабировании
  // виджета (десктоп, телефон, devicePixelRatio) и при прокрутке страницы.

  const CAPTCHA_POLAR_R = 8;
  const CAPTCHA_POLAR_A = 16;
  const CAPTCHA_THRESHOLD = 10.0;        // полярная форма: свои <= ~5, чужие >= ~15
  const CAPTCHA_COLOR_THRESHOLD = 15.0;  // цвет: same-icon ~0, цветовой вариант >> 15

  const captchaState = {
    timer: null,
    lastCanvasEl: null,
    canvasSeenAt: 0,
    lastStartClickAt: 0,
    lastClickAt: 0,
    solved: 0,
    attempts: 0,
    lastError: null,
  };

  function findCaptchaFrame() {
    const frames = document.querySelectorAll("iframe");
    for (const frame of frames) {
      try {
        if (String(frame.src || "").includes("page_action=captcha")) {
          return frame;
        }
      } catch {}
    }
    return null;
  }

  function captchaDoc(frame) {
    try {
      return frame.contentDocument;
    } catch {
      return null;
    }
  }

  function captchaClamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function captchaSegments(proj, size) {
    const segs = [];
    let ins = false;
    let s = 0;
    for (let i = 0; i < size; i++) {
      if (proj[i] > 0 && !ins) { ins = true; s = i; }
      else if (proj[i] === 0 && ins) { ins = false; segs.push([s, i - 1]); }
    }
    if (ins) segs.push([s, size - 1]);
    return segs;
  }

  // Полярный отпечаток иконки: NR радиальных колец x NA угловых секторов
  // вокруг alpha-взвешенного центра масс. Радиус — из площади непрозрачных
  // пикселей (инвариантен к повороту). Билинейная выборка серого и альфы,
  // затем сглаживание по угловой оси (гасит шум передискретизации).
  function captchaFingerprint(gray, alpha, w, x0, y0, x1, y1) {
    const NR = CAPTCHA_POLAR_R, NA = CAPTCHA_POLAR_A;
    let asum = 0, cx = 0, cy = 0, cnt = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const a = alpha[y * w + x];
        if (a > 0) {
          asum += a;
          cx += (x - x0) * a;
          cy += (y - y0) * a;
          cnt++;
        }
      }
    }
    const fp = new Float64Array(NR * NA);
    if (!cnt) return fp;
    cx /= asum;
    cy /= asum;
    const rEq = Math.sqrt(cnt / Math.PI);
    const maxR = Math.max(2.0 * rEq, 8.0);

    for (let ir = 0; ir < NR; ir++) {
      const r = (ir + 0.5) * maxR / NR;
      for (let ia = 0; ia < NA; ia++) {
        const ang = ia * 2 * Math.PI / NA;
        const px = x0 + cx + r * Math.cos(ang);
        const py = y0 + cy + r * Math.sin(ang);
        const ix = Math.floor(px), iy = Math.floor(py);
        const fx = px - ix, fy = py - iy;
        let g = 0, a = 0;
        for (let d = 0; d < 4; d++) {
          const dx = d & 1, dy = d >> 1;
          const wt = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy);
          const xx = ix + dx, yy = iy + dy;
          if (xx >= 0 && yy >= 0 && xx < w && yy < gray.length / w) {
            g += gray[yy * w + xx] * wt;
            a += alpha[yy * w + xx] * wt;
          }
        }
        fp[ir * NA + ia] = g * a / 255.0;
      }
    }
    // кольцевое сглаживание по угловой оси
    const sm = new Float64Array(NR * NA);
    for (let ir = 0; ir < NR; ir++) {
      for (let ia = 0; ia < NA; ia++) {
        sm[ir * NA + ia] = (fp[ir * NA + ia]
          + fp[ir * NA + (ia + 1) % NA]
          + fp[ir * NA + (ia + NA - 1) % NA]) / 3.0;
      }
    }
    return sm;
  }

  // Расстояние между полярными отпечатками: минимум по циклическим сдвигам
  // угловой оси (поворот иконки) и по зеркальному отражению.
  function captchaPolarDist(a, b) {
    const NA = CAPTCHA_POLAR_A, N = a.length;
    let best = Infinity;
    for (let s = 0; s < NA; s++) {
      let sum = 0, sumM = 0;
      for (let i = 0; i < N; i++) {
        const ir = (i / NA) | 0, ia = i % NA;
        const shifted = b[ir * NA + (ia + s) % NA];
        const mirrored = b[ir * NA + (NA - 1 - ia + s) % NA];
        sum += Math.abs(a[i] - shifted);
        sumM += Math.abs(a[i] - mirrored);
      }
      if (sum < best) best = sum;
      if (sumM < best) best = sumM;
    }
    return best / N;
  }

  function captchaDist(a, b) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
    return s / a.length;
  }

  // Средний цвет непрозрачных пикселей ячейки (alpha-взвешенный RGB).
  // Позиционно инвариантен: у одинаковой иконки ~0 разница даже при сдвигах,
  // у цветового варианта той же формы — большая. Без этой проверки серый
  // отпечаток сливает разные по цвету иконки в одну группу.
  function captchaAvgColor(data, w, x0, y0, x1, y1) {
    let rs = 0, gs = 0, bs = 0, as = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = (y * w + x) * 4;
        const a = data[i + 3];
        if (a > 0) {
          rs += data[i] * a;
          gs += data[i + 1] * a;
          bs += data[i + 2] * a;
          as += a;
        }
      }
    }
    return as > 0 ? [rs / as, gs / as, bs / as] : [0, 0, 0];
  }

  // Возвращает {cx, cy, counts, cellCount, canvasW, canvasH} в координатах
  // canvas, либо null. mode: "min" — самая редкая, "max" — самая частая.
  function captchaSolve(imageData, mode) {
    const w = imageData.width;
    const h = imageData.height;
    const data = imageData.data;

    const gray = new Float64Array(w * h);
    const alpha = new Float64Array(w * h);
    for (let i = 0; i < w * h; i++) {
      gray[i] = data[i * 4] * 0.299 + data[i * 4 + 1] * 0.587
              + data[i * 4 + 2] * 0.114;
      alpha[i] = data[i * 4 + 3];
    }

    const colProj = new Int32Array(w);
    const rowProj = new Int32Array(h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (alpha[y * w + x] > 10) { colProj[x]++; rowProj[y]++; }
      }
    }

    let rowBands = captchaSegments(rowProj, h);
    if (!rowBands.length) rowBands = [[0, h - 1]];

    const cells = [];
    for (const band of rowBands) {
      const ry0 = band[0], ry1 = band[1];
      const cp = new Int32Array(w);
      for (let x = 0; x < w; x++) {
        for (let y = ry0; y <= ry1; y++) {
          if (alpha[y * w + x] > 10) cp[x]++;
        }
      }
      let colSegs = captchaSegments(cp, w);
      if (!colSegs.length) colSegs = [[0, w - 1]];
      const widths = colSegs.map(seg => seg[1] - seg[0] + 1);
      const med = widths.slice().sort((p, q) => p - q)[
        Math.floor(widths.length / 2)
      ];
      for (const seg of colSegs) {
        const a = seg[0], b = seg[1];
        const n = med ? Math.max(1, Math.round((b - a + 1) / med)) : 1;
        const step = (b - a + 1) / n;
        for (let k = 0; k < n; k++) {
          const x0 = a + Math.floor(k * step);
          const x1 = a + Math.floor((k + 1) * step) - 1;
          cells.push([x0, ry0, x1, ry1]);
        }
      }
    }

    if (!cells.length) return null;

    const fps = cells.map(cell =>
      captchaFingerprint(gray, alpha, w, cell[0], cell[1], cell[2], cell[3]));
    const colors = cells.map(cell =>
      captchaAvgColor(data, w, cell[0], cell[1], cell[2], cell[3]));

    const groups = [];
    for (let i = 0; i < fps.length; i++) {
      let placed = false;
      for (const g of groups) {
        // single-linkage: близко к ЛЮБОМУ члену группы — повёрнутые иконки
        // связываются в цепочки даже при шумных поворотах. Проверка цвета
        // отсекает цветовые варианты одной формы.
        for (const j of g) {
          if (captchaPolarDist(fps[i], fps[j]) < CAPTCHA_THRESHOLD
              && captchaDist(colors[i], colors[j]) < CAPTCHA_COLOR_THRESHOLD) {
            g.push(i);
            placed = true;
            break;
          }
        }
        if (placed) break;
      }
      if (!placed) groups.push([i]);
    }

    const counts = groups.map(g => g.length);
    groups.sort((g1, g2) => mode === "max"
      ? (g2.length - g1.length) || (g1[0] - g2[0])
      : (g1.length - g2.length) || (g1[0] - g2[0]));

    const rarest = groups[0];
    const cell = cells[rarest[0]];

    return {
      cx: (cell[0] + cell[2]) / 2.0,
      cy: (cell[1] + cell[3]) / 2.0,
      counts,
      cellCount: cells.length,
      canvasW: w,
      canvasH: h,
    };
  }

  function captchaPickMode(headerText) {
    const t = String(headerText || "").toLowerCase();
    // «больше/чаще/наиболее/most/more» -> max; иначе min
    // («меньше/реже/наименее/least/fewer» и пустой текст -> min, как раньше).
    return /больше|чаще|наиболее|most|more/.test(t) ? "max" : "min";
  }

  // Клик по selection-элементу в точке (cx, cy) координат canvas.
  function captchaClick(doc, sel, cx, cy, canvasW, canvasH) {
    if (!sel) return false;

    const rect = sel.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;

    const clientX = rect.left + cx * (rect.width / canvasW);
    const clientY = rect.top + cy * (rect.height / canvasH);

    const win = doc.defaultView || window;
    const MK = win.MouseEvent;

    // Подстраховка: некоторые конфигурации включают hoverProtection —
    // mouseenter выставляет внутренний флаг наведения.
    try {
      sel.dispatchEvent(new MK("mouseenter", { view: win }));
    } catch {}

    try {
      sel.dispatchEvent(new MK("click", {
        bubbles: true,
        cancelable: true,
        view: win,
        clientX,
        clientY,
      }));
      return true;
    } catch {
      return false;
    }
  }

  function captchaResetTrackers() {
    captchaState.lastCanvasEl = null;
    captchaState.canvasSeenAt = 0;
    captchaState.lastClickAt = 0;
  }

  function captchaTick() {
    captchaState.timer = null;

    if (!cfg.autoCaptcha) return;

    try {
      const frame = findCaptchaFrame();

      if (!frame) {
        if (captchaState.lastClickAt > 0) {
          captchaState.solved++;
          note = `????? ?????? (${captchaState.solved})`; render();
        }
        captchaResetTrackers();
        return;
      }

      // Свёрнутый оверлей = капча закрыта.
      const frameRect = frame.getBoundingClientRect();
      if (frameRect.width < 2 || frameRect.height < 2) {
        if (captchaState.lastClickAt > 0) {
          captchaState.solved++;
          note = `????? ?????? (${captchaState.solved})`; render();
        }
        captchaResetTrackers();
        return;
      }

      const doc = captchaDoc(frame);
      if (!doc) return;

      const widget = doc.querySelector(".iconcaptcha-widget");
      const cls = widget ? String(widget.className) : "";
      const sel = doc.querySelector(".iconcaptcha-modal__body-selection");
      const canvas = (sel && sel.querySelector("canvas"))
                 || doc.querySelector("canvas")
                 || null;
      const now = Date.now();

      // Состояние ошибки без челленджа: ждём новую капчу от сервера.
      if (!canvas && /iconcaptcha-error/.test(cls)) {
        captchaResetTrackers();
        return;
      }

      if (!canvas) {
        // Начальное состояние «Нажми, чтобы начать проверку»: тапаем виджет.
        if (now - captchaState.lastStartClickAt > 1500) {
          const body = doc.querySelector(".iconcaptcha-modal__body") || widget;
          if (body) {
            try { body.click(); } catch {}
            captchaState.lastStartClickAt = now;
            
          }
        }
        return;
      }

      // Новый canvas -> сброс таймеров.
      if (canvas !== captchaState.lastCanvasEl) {
        captchaState.lastCanvasEl = canvas;
        captchaState.canvasSeenAt = now;
        captchaState.lastClickAt = 0;
      }

      // Виджет в состоянии загрузки (captcha-opacity): его обработчик клика
      // молча игнорирует клики — не тратим попытку, просто ждём следующий тик.
      const canvasParent = canvas.parentElement;
      if (canvasParent && canvasParent.classList
          && canvasParent.classList.contains("captcha-opacity")) return;

      // interactionDelay: не кликать сразу после появления челленджа.
      if (now - captchaState.canvasSeenAt < 600) return;

      // Пауза после предыдущего клика (ждём ответ сервера / сброс виджета).
      if (now - captchaState.lastClickAt < 1500) return;

      const headerEl = doc.querySelector(".iconcaptcha-modal__header");
      const header = headerEl ? (headerEl.innerText || headerEl.textContent || "") : "";
      const mode = captchaPickMode(header);

      const ctx = canvas.getContext("2d");
      if (!ctx) { captchaState.lastClickAt = now; return; }

      let imageData;
      try {
        imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      } catch (err) {
        captchaState.lastError = String(err);
        captchaState.lastClickAt = now;
        return;
      }

      const result = captchaSolve(imageData, mode);
      if (!result) { captchaState.lastClickAt = now; return; }

      const clicked = captchaClick(doc, sel, result.cx, result.cy,
                                   result.canvasW, result.canvasH);
      captchaState.lastClickAt = now;
      captchaState.attempts++;

      if (clicked) {
        
      } else {
        
      }
    } catch (err) {
      captchaState.lastError = String(err);
    } finally {
      // ВАЖНО: finally, а не хвостовой if — иначе любой ранний return выше
      // (например «капчи нет» -> return) убьёт солвер навсегда, и он не
      // перепланируется. finally выполняется даже при return из try.
      if (cfg.autoCaptcha) {
        captchaState.timer = setTimeout(
          captchaTick,
          Math.max(200, Number(cfg.captchaPollMs) || 500)
        );
      }
    }
  }

  function startCaptchaSolver() {
    stopCaptchaSolver();
    if (!cfg.autoCaptcha) return;
    captchaState.timer = setTimeout(captchaTick, 300);
    
  }

  function stopCaptchaSolver() {
    if (captchaState.timer) {
      clearTimeout(captchaState.timer);
      captchaState.timer = null;
    }
  }

  function captcha() {
    return [...document.querySelectorAll('iframe')].some(f =>
      f.getClientRects().length && /[?&](?:page_action|a)=captcha(?:&|$)/i.test(f.src));
  }

  function onMessage(event) {
    if (event.currentTarget !== ws || typeof event.data !== 'string') return;
    let updated = false;
    const seenAwards = new Set();
    for (const line of event.data.split(/\r?\n/)) {
      if (/^(?:LOGOUT|900 |KICK |DISCONNECT\b)/.test(line)) {
        reset('Ожидание расстановки');
        continue;
      }
      if (/^BROWSER \d+ .*?[?&#]a=captcha(?:&| |$)/i.test(line)) {
        if (!cfg.autoCaptcha && running) stop('Пройди капчу и нажми «Старт»');
        continue;
      }
      if (line.startsWith(':adv PRIVMSG ') && syncRoom()) {
        if (readAward(game, line, player, seenAwards)) updated = true;
        continue;
      }
      if (!/^(?:VIEW_SCRIPT|ADD_VIEW|ACTION) /.test(line) || !syncRoom()) continue;
      if (!receive(game, line, player)) continue;
      updated = true;
    }
    if (updated) tick();
  }

  function disconnect() {
    if (ws) {
      ws.removeEventListener('message', onMessage);
      ws.removeEventListener('close', disconnect);
      ws = null;
    }
    reset('Соединение закрыто');
  }

  function watch(socket, text) {
    if (socket.readyState !== WebSocket.OPEN || new URL(socket.url).origin !== build.server) return;
    if (socket !== ws) {
      if (ws) disconnect();
      ws = socket;
      ws.addEventListener('message', onMessage);
      ws.addEventListener('close', disconnect);
      note = '';
    }
    if (typeof text !== 'string') return;
    const join = /^JOIN\s+(\S+)/i.exec(text);
    if (join) {
      // Вход в уже открытую планету не должен отменять первый запуск.
      if (lane && join[1].toLowerCase() !== lane.toLowerCase()) reset('Ожидание расстановки');
    } else if (/^(?:QUIT\b|PART\b|LOGOUT\b)/.test(text)) reset('Ожидание расстановки');
    const cmd = /^ACTION (\d+) (\d+)\s*$/.exec(text);
    const ball = cmd && cmd[2] === game.target &&
      Object.keys(build.actions).find(id => build.actions[id].id === Number(cmd[1]));
    if (ball) {
      if (game.sent) game.turn = 'wait';
      game.sent = ball;
      lastRequest = Date.now();
    }
  }

  function observedSend(data) {
    const result = nativeSend.call(this, data);
    try { watch(this, data); } catch (e) { console.warn('[GalaxyBowling]', e); }
    return result;
  }
  WebSocket.prototype.send = observedSend;

  const closed = new WeakSet();
  function closeReward() {
    if (!cfg.autoClose) return;
    for (const frame of document.querySelectorAll('iframe')) {
      if (!frame.offsetWidth || closed.has(frame) || !frame.contentDocument) continue;
      const text = frame.contentDocument.body.textContent.trim();
      if (/выиграли|выигрыва|вы получили|твой выигрыш|ваш выигрыш|ваши призы|поздравляем/i.test(text) &&
          /боулинг|кегл|бросок|шар|bowling/i.test(text) &&
          !/купить|оплатить|подтверд|капча|captcha/i.test(text)) {
        closed.add(frame);
        const dialog = frame.closest('.mdc-dialog--open');
        const button = dialog?.querySelector('.dialog__close-button');
        if (button) {
          button.click();
          setTimeout(() => { if (dialog.isConnected && dialog.classList.contains('mdc-dialog--open')) dialog.remove(); }, 300);
        } else frame.remove();
        return;
      }
    }
    const dialogs = [...document.querySelectorAll('.mdc-dialog--open')];
    for (const frame of document.querySelectorAll('iframe')) {
      if (frame.offsetWidth && frame.contentDocument) {
        dialogs.push(...frame.contentDocument.querySelectorAll('[role=dialog],.modal,.popup,.mdc-dialog--open'));
      }
    }
    for (const dialog of dialogs) {
      if (!dialog.offsetWidth || closed.has(dialog) || dialog.querySelector('input, .mdc-menu, iframe')) continue;
      const text = dialog.textContent.trim();
      if (!/выиграли|выигрыва|вы получили|твой выигрыш|ваш выигрыш|ваши призы|поздравляем/i.test(text) ||
          !/боулинг|кегл|бросок|шар|bowling/i.test(text) ||
          /купить|оплатить|подтверд|капча|captcha/i.test(text)) continue;
      const button = [...dialog.querySelectorAll('button,[role=button],.dialog__close-button')].find(el =>
        el.offsetWidth && !el.disabled && (el.matches('.dialog__close-button') || /^(закрыть|ок|ok|понятно|×)$/i.test(el.textContent.trim())));
      if (button) {
        closed.add(dialog);
        button.click();
        return;
      }
    }
  }

  function tick() {
    if (!root) return;
    syncRoom();
    expireRequest();
    syncStock();
    closeReward();
    if (running) {
      if (!supported() || !lane || (ws && ws.readyState !== WebSocket.OPEN)) return stop('Нет связи с игрой');
      if (!cfg.autoCaptcha && captcha()) return stop('Пройди капчу и нажми «Старт»');
      // На уже открытой планете соединение видно только после первой отправки клиента.
      if (!ws) return render();
      // Заявка могла пройти без видимого ответа. Эту расстановку пропускаем целиком.
      const ball = choice(game, cfg);
      if (ball && game.stock[ball] === 0) return stop(`${build.actions[ball].name} шар: остаток 0`);
      if (ball && Date.now() - lastRequest > 1000 && room() && room() === lane && nick() && nick() === player) {
        game.sent = ball;
        lastRequest = Date.now();
        try {
          nativeSend.call(ws, `ACTION ${build.actions[ball].id} ${game.target}\r\n`);
        } catch {
          reset('Отправка не удалась');
          return;
        }
      }
    }
    render();
  }

  function save() {
    try {
      localStorage.setItem(key, JSON.stringify({ ...cfg, known: [...known] }));
    } catch { note = 'Настройки действуют до перезагрузки'; }
  }

  function apply() {
    const first = $('#first').value;
    const second = $('#second').value;
    cfg = {
      first, second: second === 'none' ? 'none' : second || first, mixed: Boolean(second && second !== 'none'), autoClose: $('#auto').checked,
      limit: Number($('#limit').value), extra: $('#extra').checked, extraBall: $('#extraBall').value,
      zero: $('#zero').checked, zeroBall: $('#zeroBall').value,
      autoCaptcha: $('#captcha').checked, captchaPollMs: cfg.captchaPollMs,
      prizes: [...root.querySelectorAll('#prizes input:checked')].map(e => e.value)
    };
    note = '';
    save();
    $('#filter').open = false;
    showFilter();
    $('#apply').textContent = 'Применено';
  }

  function showFilter() {
    const off = $('#second').value === 'none';
    $('#limit').disabled = off;
    $('#extra').disabled = off || $('#limit').value === '5';
    $('#extraBall').disabled = $('#extra').disabled || !$('#extra').checked;
    $('#zeroBall').disabled = !$('#zero').checked;
    $('#rule').textContent = off ? 'Добивание выключено' :
      `Осталось ${$('#limit').value} или меньше — обычное добивание.` +
      ($('#limit').value === '5' ? '' : $('#extra').checked ? ' Больше — замена шара.' : ' Больше — пропуск.');
    const selected = root.querySelectorAll('#prizes input:checked');
    $('#filter summary').textContent = 'Призы: ' + (selected.length === 0 ? 'любые' :
      selected.length === 1 ? label(selected[0].value) : `выбрано ${selected.length}`);
  }

  function addPrize(id) {
    const row = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = id;
    box.checked = cfg.prizes.includes(id);
    const icon = document.createElement('img');
    icon.src = image(id);
    icon.alt = '';
    row.append(box, icon, document.createTextNode(label(id)));
    $('#prizes').append(row);
  }

  function renderStats() {
    for (const [id, n] of Object.entries(game.stock)) {
      const input = $('#stock-' + id);
      input.disabled = running || !lane;
      if (root.activeElement !== input && input.value !== String(n ?? '')) input.value = n ?? '';
    }
    const exact = Object.keys(game.awards).length > 0;
    const items = exact ? game.awards : game.won;
    const total = Object.values(items).reduce((a,b) => a+b, 0);
    const summary = `${exact ? 'Получено призов' : 'Сбито кеглей'}: ${total} · Бросков: ${game.ownThrows}`;
    if ($('#stats summary').textContent === summary) return;
    $('#stats summary').textContent = summary;
    const list = $('#won');
    list.replaceChildren();
    $('#stats small').textContent = exact ? 'За сеанс на этой планете, по сообщениям игры о выигрыше.' :
      'По значкам сбитых кеглей. Жду сообщение игры о выигрыше.';
    for (const [id, count] of Object.entries(items)) {
      const name = exact ? id : label(id);
      const key = exact ? Object.keys(build.prizes).find(k => label(k) === name) : id;
      const icon = document.createElement(key ? 'img' : 'span');
      if (key) {
        icon.onerror = () => { icon.style.visibility = 'hidden'; };
        icon.src = image(key);
        icon.alt = '';
      }
      const value = document.createElement('b');
      value.textContent = `×${count}`;
      list.append(icon, document.createTextNode(name), value);
    }
  }

  function render() {
    if (!root) return;
    const ready = ws?.readyState === WebSocket.OPEN;
    const info = !supported() ? 'Версия клиента не проверена' : !lane ? 'Открой планету Bowling' :
      !ready ? 'Жду подключения' : !game.synced ? 'Жду новую расстановку' :
      game.sent ? 'Жду подтверждения броска' : game.turn === 'wait' ? 'Жду 5 новых кеглей' :
      game.turn === 'follow' && !choice(game, cfg) && game.green ? 'Жду 5 новых кеглей' :
      !game.green ? 'Жду зелёный сигнал' :
      !choice(game, cfg) ? 'Жду выбранный приз' : game.turn === 'follow' ? 'Добивание' : 'Можно бросать';
    const status = note || (running || !lane || !ready || !supported() ? info : 'Остановлено');
    if ($('#status').textContent !== status) $('#status').textContent = status;
    const start = $('#start');
    const caption = running ? 'Запущено' : 'Старт';
    if (start.textContent !== caption) start.textContent = caption;
    start.disabled = running || !lane || !supported();
    $('#stop').disabled = !running;
    renderStats();
    if (!game.synced) return;
    for (const id of game.pins) {
      if (!id || known.has(id) || hidden.has(id)) continue;
      known.add(id);
      addPrize(id);
      save();
    }
  }

  function mount() {
    const host = document.createElement('div');
    host.id = 'galaxy-bowling';
    document.body.append(host);
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>
        :host{position:fixed;top:12px;left:calc(50% - 22px);z-index:2147483646;color-scheme:dark;width:44px;
          font:14px/1.35 "Segoe UI",sans-serif;color:#f4f6ff;--a:#91e4f8;--edge:#46537a;pointer-events:none}
        *{box-sizing:border-box}
        #gear,section{pointer-events:auto}
        #gear{display:block;margin:0;width:44px;height:44px;padding:0;font-size:20px;line-height:1;
          touch-action:manipulation;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
        #gear[aria-expanded=true]{color:#102344;background:var(--a)}
        :host(.closed) section{display:none}
        section{position:absolute;top:calc(100% + 8px);overflow:auto;overscroll-behavior:contain;
          background:#182140;border:1px solid var(--edge);border-radius:14px;box-shadow:0 12px 40px #080f2650;padding:12px}
        button,select{cursor:pointer;border:1px solid var(--edge);background:#26335b;color:inherit;
          font:600 14px "Segoe UI",sans-serif;min-height:44px;border-radius:10px;padding:0 9px}
        button:enabled:hover,select:enabled:hover,label:has(input):hover{background:#364978}
        button:disabled,select:disabled{opacity:.55;cursor:default}
        :focus-visible{outline:2px solid #ffd47c;outline-offset:1px}
        header,footer,.pair{display:flex;gap:7px}
        header{align-items:center;justify-content:space-between;margin-bottom:10px;font-size:16px}
        #status{color:var(--a);font-size:13px;text-align:right}
        img{object-fit:contain}
        input{width:17px;height:17px;margin:0;accent-color:var(--a);flex-shrink:0}
        label:has(input){display:flex;align-items:center;gap:7px;min-height:44px;border-radius:6px;cursor:pointer}
        .pair label,footer button{flex:1;min-width:0}
        #rule,small{display:block;margin:6px 0 0;color:var(--a);font-size:13px}
        #limits{align-items:end;margin-top:4px}
        #stats{margin-bottom:10px}
        #limits div{flex:1;min-width:0}
        .zero-row{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(0,1fr);align-items:center;gap:8px;margin-top:7px}
        .zero-row label{min-width:0;line-height:1.25;overflow-wrap:anywhere}
        .zero-row select{min-width:0;width:100%;margin:0;min-height:44px}
        #stock{display:flex;gap:6px;margin-top:6px}
        #stock label{flex:1;display:block;font-size:12px;min-width:0}
        #stock input{display:block;width:100%;height:44px;margin-top:4px;background:#26335b;
          color:inherit;border:1px solid var(--edge);border-radius:8px;font:600 16px "Segoe UI";text-align:center}
        #stock input:disabled{opacity:1;border-color:transparent}
        #won{display:grid;grid-template-columns:24px 1fr auto;align-items:center;gap:6px;overflow-wrap:anywhere}
        #won img{width:24px;height:24px}
        #stats small{margin:8px 0}
        select{display:block;width:100%;margin-top:5px;font-weight:400;padding:0 4px}
        details{margin-top:7px;border-bottom:1px solid var(--edge)}
        summary{cursor:pointer;padding:12px 0;overflow-wrap:anywhere}
        summary:hover{color:var(--a)}
        #prizes{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 6px;
          max-height:224px;overflow:auto}
        #prizes label{font-size:13px;line-height:1.15;gap:4px;padding:2px;overflow-wrap:anywhere}
        #prizes img{width:24px;height:24px}
        #start:enabled{color:#102344;background:var(--a)}
        #start:has(+ #stop:enabled){opacity:1;color:var(--a);font-size:13px;padding-inline:3px}
        #stop:enabled{color:#ffc1c8;border-color:#e48799}
        footer{position:sticky;bottom:-12px;background:#182140;padding:8px 0 12px;margin-bottom:-12px}
        #apply{flex:1.45}
        @media(max-width:370px){
          section{padding-inline:8px}
          #stock label{font-size:12px;overflow-wrap:anywhere}
          footer button{padding-inline:4px}
        }
        @media(max-width:350px){
          #stock label:last-child{font-size:0}
          #stock label:last-child::before{content:"Электр.";font-size:12px}
        }
        @media(max-width:330px){
          header,.pair{flex-direction:column}
          #limits{align-items:stretch}
          #stock{flex-direction:column}
          #stock label{display:flex;justify-content:space-between}
          #stock input{width:45%}
          #prizes{grid-template-columns:1fr}
        }
      </style>
      <button id="gear" type="button" aria-expanded="true" aria-controls="panel" aria-label="Меню настроек" title="Меню">⚙</button>
      <section id="panel">
        <header><strong>Боулинг</strong><span id="status" role="status"></span></header>
        <strong>Остаток шаров</strong>
        <div id="stock">
          <label>Зелёные<input id="stock-green" type="number" min="0" placeholder="—"></label>
          <label>Красные<input id="stock-red" type="number" min="0" placeholder="—"></label>
          <label>Электрические<input id="stock-electric" type="number" min="0" placeholder="—"></label>
        </div>
        <small>Для сверки открой правила боулинга или введи остаток на паузе.</small>
        <details id="stats"><summary></summary><div id="won"></div>
          <small>За сеанс на этой планете, по значкам сбитых кеглей. Зачисление призов проверь в игре.</small>
        </details>
        <div class="pair">
          <label>Первый бросок<select id="first"></select></label>
          <label>Добивание<select id="second"><option value="none">Нет</option><option value="">Тем же шаром</option></select></label>
        </div>
        <div class="pair" id="limits">
          <label>Осталось кеглей<select id="limit">
            <option value="1">До 1</option><option value="2">До 2</option>
            <option value="3">До 3</option><option value="4">До 4</option>
            <option value="5">До 5</option>
          </select></label>
          <div>
            <label><input type="checkbox" id="extra">Если больше</label>
            <select id="extraBall" aria-label="Шар для добивания сверх порога"></select>
          </div>
        </div>
        <div class="zero-row">
          <label><input type="checkbox" id="zero">Если первый бросок не сбил кегли</label>
          <select id="zeroBall" aria-label="Шар при нулевом результате первого броска"></select>
        </div>
        <p id="rule"></p>
        <details id="filter"><summary>Призы: любые</summary><div id="prizes"></div></details>
        <label><input id="auto" type="checkbox">Автозакрытие наград</label>
        <label><input id="captcha" type="checkbox">Авторешение капчи</label>
        <footer><button id="start">Старт</button><button id="stop">Стоп</button><button id="apply">Применить</button></footer>
      </section>`;
    for (const name of ['first', 'second', 'extraBall', 'zeroBall']) {
      const select = $('#' + name);
      for (const [id, ball] of Object.entries(build.actions)) select.add(new Option(ball.name, id));
      select.value = name === 'second' && !cfg.mixed && cfg.second !== 'none' ? '' : cfg[name];
    }
    $('#limit').value = cfg.limit;
    $('#extra').checked = cfg.extra;
    $('#zero').checked = cfg.zero;
    for (const id of Object.keys(build.actions)) {
      const input = $('#stock-' + id);
      input.onchange = event => {
        event.stopPropagation();
        const n = input.valueAsNumber;
        if (!running && lane && (input.value === '' || (Number.isSafeInteger(n) && n >= 0))) {
          game.stock[id] = input.value === '' ? null : n;
        }
        input.value = game.stock[id] ?? '';
      };
    }
    $('#auto').checked = cfg.autoClose;
    $('#captcha').checked = cfg.autoCaptcha;
    for (const id of known) addPrize(id);
    showFilter();
    const panelClosed = (() => { try { return localStorage.getItem(panelKey) === '0'; } catch { return false; } })();
    root.host.classList.toggle('closed', panelClosed);
    const gear = $('#gear'), panel = $('#panel');
    gear.setAttribute('aria-expanded', String(!panelClosed));
    clampPosition = () => {
      const phone = touchPointer.matches && Math.min(screen.width, screen.height) <= 600;
      const view = window.visualViewport;
      const left = view?.offsetLeft ?? 0, top = view?.offsetTop ?? 0;
      const width = view?.width ?? innerWidth, height = view?.height ?? innerHeight;
      const w = gear.offsetWidth, h = gear.offsetHeight;
      // Оставляем место для названия Bowling, счётчика игроков и стрелки.
      const defaultX = phone ? Math.max(224, width * 0.63 - w / 2) : (width - w) / 2;
      const x = Math.max(4, Math.min(defaultX, width - w - 4));
      const y = phone ? 6 : 12;
      host.style.left = left + x + 'px';
      host.style.top = top + y + 'px';
      const panelWidth = Math.min(344, width - 24);
      panel.style.width = panelWidth + 'px';
      const panelX = Math.max(4, Math.min(x + (w - panelWidth) / 2, width - panelWidth - 4));
      panel.style.left = panelX - x + 'px';
      panel.style.maxHeight = Math.max(0, height - y - h - 12) + 'px';
    };
    clampPosition();
    touchPointer.addEventListener('change', clampPosition);
    window.addEventListener('resize', clampPosition);
    window.visualViewport?.addEventListener('resize', clampPosition);
    window.visualViewport?.addEventListener('scroll', clampPosition);
    gear.onclick = () => {
      const closed = root.host.classList.toggle('closed');
      gear.setAttribute('aria-expanded', String(!closed));
      try { localStorage.setItem(panelKey, closed ? '0' : '1'); } catch { /* Хранилище может быть отключено. */ }
    };
    root.addEventListener('change', () => {
      showFilter();
      $('#apply').textContent = 'Применить';
    });
    $('#apply').onclick = () => { apply(); tick(); };
    $('#start').onclick = () => { apply(); running = true; tick(); };
    $('#stop').onclick = () => stop();
    tick();
    timer = setInterval(tick, 500);
    startCaptchaSolver();
  }

  window.GalaxyBowling = {
    status: () => ({ ...game, awards: {...game.awards}, won: {...game.won}, stock: {...game.stock}, rewardBalls: [...game.rewardBalls], follow: game.turn === 'follow', sent: !!game.sent,
      pins: [...game.pins], running, lane, connected: ws?.readyState === WebSocket.OPEN,
      next: choice(game, cfg), note, config: structuredClone(cfg),
      captcha: { solver: Boolean(captchaState.timer), solved: captchaState.solved,
        attempts: captchaState.attempts, error: captchaState.lastError } }),
    stop: () => stop(),
    captcha: { solve: captchaSolve, pickMode: captchaPickMode, state: captchaState, findFrame: findCaptchaFrame },
    destroy() {
      document.removeEventListener('DOMContentLoaded', mount);
      clearInterval(timer);
      if (clampPosition) window.removeEventListener('resize', clampPosition);
      if (clampPosition) touchPointer.removeEventListener('change', clampPosition);
      window.visualViewport?.removeEventListener('resize', clampPosition);
      window.visualViewport?.removeEventListener('scroll', clampPosition);
      stopCaptchaSolver();
      disconnect();
      if (WebSocket.prototype.send === observedSend) WebSocket.prototype.send = nativeSend;
      root?.host.remove();
      delete window.GalaxyBowling;
    }
  };
  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount, { once: true });
})();