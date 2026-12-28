'use strict';

const body = document.body;
const canvas = document.querySelector('#canvas');
const touch = document.querySelector('#touch');
const full = document.querySelector('#full');
const music = document.querySelector('audio');
const statusText = document.querySelector('#status');
const progress = document.querySelector('progress');
const version = document.querySelector('meta[name="game-version"]').content;
const storePrefix = 'skatesworder.';
const controls = new Uint8Array(512);
const encoder = new TextEncoder();
const pointers = new Map();
let mouseButtons = 0;
let padKeys = new Set();
let activePad = null;
let padConnected = false;
let padStick = '';
let taps = [];
let mode = 'keyboard';
let inset = 0;

// Report the hidden edges in the game's 540-unit coordinate system.
function updateInset() {
  const rect = canvas.getBoundingClientRect();
  const crop = Math.max(0, rect.bottom - window.innerHeight);
  inset = rect.height ? Math.ceil(540 * crop / rect.height) : 0;
  publish();
}
new ResizeObserver(updateInset).observe(canvas);
window.addEventListener('resize', updateInset);

function padLegend(style) {
  const ps = style === 'playstation';
  const labels = ps ? ['×','□','L2','R2','Options'] : ['A','X','LT','RT','Menu'];
  document.querySelectorAll('#pad [data-button]').forEach((key,i) => key.textContent = labels[i]);
}

// A tap can start and end between two game frames. Keep the press until
// the Lua side acknowledges it, separately from currently held inputs.
function publish() {
  const held = new Set([...padKeys, ...Array.from(pointers.values(), b => b.dataset.key)]);
  if (padStick) held.add(padStick);
  if (mouseButtons & 1) held.add('q');
  if (mouseButtons & 2) held.add('e');
  const message = mode + '/' + inset + ':' + [...held].join(' ') + ':' + taps.join(' ') + '\n';
  encoder.encodeInto(message, controls);
  if (body.dataset.mode !== mode) body.dataset.mode = mode;
}

function press(key) {
  if (taps.length < 32) taps.push(key);
  publish();
}

function release(id) {
  const button = pointers.get(id);
  if (!button) return; // pointerup is normally followed by lostpointercapture
  pointers.delete(id);
  if (![...pointers.values()].includes(button)) button.classList.remove('held');
  publish();
}

function setTouch(enabled) {
  for (const id of pointers.keys()) release(id);
  body.classList.toggle('touch', enabled);
  touch.setAttribute('aria-pressed', enabled);
  mode = enabled ? 'touch' : padConnected ? 'pad' : 'keyboard';
  publish();
}
setTouch(matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0);
touch.onclick = () => setTouch(!body.classList.contains('touch'));

// Safari can recognize a double tap or a pinch even when pointerdown
// was cancelled. Cancel the native gestures, keeping every pointer press.
// Header buttons and the retry link still need their native click events.
function preventGameGesture(event) {
  if (!event.cancelable || !body.classList.contains('touch')) return;
  if (event.target.closest?.('header, a') && event.touches?.length < 2) return;
  event.preventDefault();
}
for (const name of ['touchstart','touchmove','touchend','gesturestart','gesturechange','gestureend','dblclick']) {
  document.addEventListener(name, preventGameGesture, {capture: true, passive: false});
}

for (const button of document.querySelectorAll('[data-key]')) {
  button.onpointerdown = e => {
    if (e.button !== 0) return;
    e.preventDefault();
    button.setPointerCapture(e.pointerId);
    mode = 'touch';
    const held = [...pointers.values()].includes(button);
    pointers.set(e.pointerId, button);
    button.classList.add('held');
    if (!held) press(button.dataset.key);
  };
  button.onpointerup = button.onlostpointercapture = button.onpointercancel = e => release(e.pointerId);
}

canvas.onpointerdown = e => {
  if (body.dataset.scene === 'play') {
    if (e.pointerType === 'mouse' && (e.button === 0 || e.button === 2)) {
      canvas.setPointerCapture(e.pointerId);
      mouseButtons = e.buttons & 3;
      publish();
    }
    return;
  }
  if (e.button !== 0) return;
  const rect = canvas.getBoundingClientRect();
  const x = Math.floor((e.clientX - rect.left) * 960 / rect.width);
  const y = Math.floor((e.clientY - rect.top) * 540 / rect.height);
  if (e.pointerType === 'touch') mode = 'touch';
  press('@' + x + ',' + y);
};

// A second mouse button changes the buttons mask via pointermove.
canvas.onpointermove = e => {
  if (mouseButtons && e.pointerType === 'mouse' && mouseButtons !== (e.buttons & 3)) {
    mouseButtons = e.buttons & 3;
    publish();
  }
};
function releaseMouse() {
  if (!mouseButtons) return;
  mouseButtons = 0;
  publish();
}
canvas.onpointerup = canvas.onpointercancel = canvas.onlostpointercapture = e => {
  if (e.pointerType === 'mouse') releaseMouse();
};

function clearInput() {
  releaseMouse();
  for (const id of pointers.keys()) release(id);
  padKeys.clear();
  padStick = '';
  taps = [];
  press('blur');
}
window.addEventListener('blur', clearInput);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearInput();
    music.pause();
  } else playMusic();
});

function fullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
}
full.hidden = !document.fullscreenEnabled;
full.onclick = fullscreen;
window.addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (['Space','ArrowLeft','ArrowRight','ArrowUp','ArrowDown','F3','Enter'].includes(e.code)
    || (e.code === 'Tab' && body.dataset.scene === 'park')) e.preventDefault();
  if (e.code === 'KeyF' && !e.repeat && !full.hidden) fullscreen();
  mode = padConnected ? 'pad' : 'keyboard';
  publish();
}, true);
document.addEventListener('contextmenu', e => e.preventDefault());

// Xbox 360, Xbox One and DualSense share the browser's standard layout.
// Use physical positions regardless of platform-specific controller IDs.
const standardButtons = {jump:0, cancel:1, trick:2, previous:4, next:5, back:8, start:9};
const rawSwitchButtons = {...standardButtons, jump:1, cancel:0, trick:3};
const rawProButtons = {...rawSwitchButtons, trick:4, previous:6, next:7, back:10, start:11};

// A raw Pro 2 (Bluetooth 2dc8:6006) has a hat switch, two extra
// face-button slots and analog triggers. Never apply this to a browser
// that has already translated it to the standard Gamepad layout.
function readPad(pad, before) {
  const next = new Set();
  const held = i => pad.buttons[i]?.pressed || pad.buttons[i]?.value > .5;
  const rawPro = !pad.mapping && /8bitdo pro 2|2dc8.*6006/i.test(pad.id);
  const buttons = rawPro ? rawProButtons
    : !pad.mapping && /switch pro controller/i.test(pad.id) ? rawSwitchButtons : standardButtons;
  if (held(buttons.jump)) next.add('space');
  if (held(buttons.cancel)) next.add('escape');
  if (held(buttons.trick)) next.add('w');
  if (held(buttons.start)) next.add('start');
  if (held(buttons.back)) next.add('back');
  if (held(buttons.previous)) next.add('[');
  if (held(buttons.next)) next.add(']');

  if (rawPro) {
    // Chromium on macOS indexes the hat at usage 0x39 - 0x30.
    // Neutral may be outside [-1,1], or zero before the first report.
    const hat = pad.axes[9];
    const step = (hat + 1) * 3.5;
    const index = Math.round(step);
    if (index >= 0 && index < 8 && Math.abs(step - index) < .2) {
      const dirs = ['up','right','down','left'];
      next.add(dirs[Math.floor(index/2)]);
      if (index % 2) next.add(dirs[(index+1)/2 % 4]);
    }
    // HID brake and accelerator fill the first unused axis slots.
    if (pad.axes.length >= 10 ? pad.axes[4] > 0 : held(8)) next.add('q');
    if (pad.axes.length >= 10 ? pad.axes[3] > 0 : held(9)) next.add('e');
  } else {
    if (held(6)) next.add('q');
    if (held(7)) next.add('e');
    ['up','down','left','right'].forEach((key,i) => {
      if (held(12+i)) next.add(key);
    });
  }
  function stick(value, low, high) {
    if (next.has(low) || next.has(high)) return;
    if (value < -(before.has(low) ? .32 : .5)) next.add(low);
    else if (value > (before.has(high) ? .32 : .5)) next.add(high);
  }
  stick(pad.axes[0], 'left', 'right');
  stick(pad.axes[1], 'up', 'down');
  return next;
}

// Send the stick's exact angle as well, for steering in the skatepark. Leave it
// out when the D-pad is held, so that keeps priority.
function readStick(pad, keys) {
  const [x = 0, y = 0] = pad.axes;
  if (Math.hypot(x, y) < .35) return '';
  if ((keys.has('left') && x > -.3) || (keys.has('right') && x < .3)
    || (keys.has('up') && y > -.3) || (keys.has('down') && y < .3)) return '';
  // Steps of 0.05 avoid republishing sensor noise.
  const part = v => Math.round(Math.max(-1, Math.min(1, v)) * 20) * 5;
  return 'stick=' + part(x) + ',' + part(y);
}

function pollPad() {
  let list;
  try { list = navigator.getGamepads?.() || []; }
  catch { list = []; } // Release held controls if access is lost.
  // Most phones never have a controller. Still check every frame for a
  // connection and run the regular release path on disconnect.
  const connected = list.some(p => p?.connected);
  if (padConnected !== connected) {
    padConnected = connected;
    if (connected) {
      mode = 'pad';
      publish();
    }
  }
  if (activePad === null && mode !== 'pad' && !padKeys.size && !connected) {
    requestAnimationFrame(pollPad);
    return;
  }
  const pads = Array.from(list).filter(p => p && p.connected);
  let next = new Set();
  let selected = null;
  if (!document.hidden && document.hasFocus()) {
    // Keep a held combo on one controller. An idle slot must never block another pad.
    const current = pads.find(p => p.index === activePad);
    if (current) {
      next = readPad(current, padKeys);
      if (next.size) selected = current.index;
    }
    if (!next.size) {
      for (const pad of pads) {
        if (pad === current) continue;
        next = readPad(pad, new Set());
        if (next.size) {
          selected = pad.index;
          break;
        }
      }
    }
  }
  const chosen = pads.find(p => p.index === selected);
  const stick = chosen ? readStick(chosen, next) : '';
  if (stick !== padStick || selected !== activePad || next.size !== padKeys.size || [...next].some(k => !padKeys.has(k))) {
    const before = selected === activePad ? padKeys : new Set();
    activePad = selected;
    padKeys = next;
    padStick = stick;
    if (next.size) {
      mode = 'pad';
      if (!unlocked && music.paused && music.src) {
        music.play().catch(() => { if (!unlocked) document.querySelector('#sound').hidden = false; });
      }
    }
    for (const key of next) {
      if (!before.has(key) && taps.length < 32) taps.push('!' + key);
    }
    publish();
  }
  if (!pads.length && mode === 'pad') {
    mode = body.classList.contains('touch') ? 'touch' : 'keyboard';
    publish();
  }
  requestAnimationFrame(pollPad);
}

// Browsers can defer sound until the first user gesture. The engine makes its
// own context for effects and resumes it once, on touchstart, which iOS does
// not accept as a gesture. Keep every context so unlock can retry them all.
const contexts = [];
if (window.AudioContext) {
  window.AudioContext = class extends AudioContext {
    constructor(...options) {
      super(...options);
      contexts.push(this);
    }
  };
}
let unlocked = false;
let gainNode, trackGain = 1;
function playMusic() {
  if (unlocked && music.src && music.paused && !document.hidden) music.play().catch(() => {});
}
function setGain(gain) {
  trackGain = gain;
  if (gainNode) gainNode.gain.value = gain;
  else music.volume = gain;
}
function unlock() {
  if (!unlocked) {
    unlocked = true;
    document.querySelector('#sound').hidden = true;
    // iOS ignores media element volume changes. Mix through a gain node.
    if (window.AudioContext) {
      const context = new AudioContext();
      gainNode = context.createGain();
      gainNode.gain.value = trackGain;
      music.volume = 1;
      context.createMediaElementSource(music).connect(gainNode).connect(context.destination);
    }
  }
  for (const context of contexts) {
    // iOS reports 'interrupted' after a call or another app takes the sound.
    if (context.state !== 'running' && context.state !== 'closed') context.resume().catch(() => {});
  }
  playMusic();
}
for (const event of ['pointerdown','pointerup','touchend','keydown']) window.addEventListener(event, unlock, true);
music.onended = () => press('ended');

// The version file is tiny. A fresh query also bypasses the Pages edge cache.
let checking = false;
let pendingVersion;
let navigating = false;

function applyUpdate() {
  if (!pendingVersion || navigating || document.hidden) return;
  if (!['title', 'end'].includes(body.dataset.scene)) return;
  const url = new URL(location.href);
  // If an edge served the old HTML during deployment, avoid a reload loop.
  if (url.searchParams.get('release') === pendingVersion) return;
  navigating = true;
  url.searchParams.set('release', pendingVersion);
  location.replace(url.href);
}

async function checkVersion() {
  if (checking || navigating || document.hidden || !navigator.onLine) return;
  checking = true;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch('version.txt?check=' + Date.now(), {
      cache: 'no-store', signal: controller.signal
    });
    if (!response.ok) return;
    const latest = (await response.text()).trim();
    if (!/^[a-f0-9]{16}$/.test(latest)) return;
    pendingVersion = latest !== version ? latest : null;
    applyUpdate();
  } catch {
    // A connection loss should never stop a running game.
  } finally {
    clearTimeout(timeout);
    checking = false;
  }
}

window.addEventListener('pageshow', checkVersion);
document.addEventListener('visibilitychange', checkVersion);
window.addEventListener('online', checkVersion);
setInterval(checkVersion, 60000);

function fail(message) {
  body.dataset.scene = 'loading';
  progress.hidden = true;
  statusText.textContent = message;
  document.querySelector('#load a').hidden = false;
}
function output(line) {
  if (line === 'web:consumed') {
    taps = [];
    publish();
  } else if (line.startsWith('web:scene ')) {
    releaseMouse();
    // Preserve the play viewport and pause target through the finishing shot.
    const scene = line.slice(10);
    body.dataset.scene = scene === 'finale' ? 'play' : scene;
    for (const control of document.querySelectorAll('.bank button:not([data-key="p"])')) {
      control.style.visibility = scene === 'finale' ? 'hidden' : '';
    }
    applyUpdate();
    for (const id of pointers.keys()) release(id);
  } else if (line.startsWith('web:gain ')) {
    setGain(Number(line.slice(9)));
  } else if (line.startsWith('web:track ')) {
    const [,gain,...title] = line.split(' ');
    music.src = 'music/' + encodeURIComponent(title.join(' ')) + '.mp3?v=' + version;
    setGain(Number(gain));
    playMusic();
  } else if (line.startsWith('web:save ')) {
    const [,name,...data] = line.split(' ');
    if (name === 'prompts.txt') padLegend(data[0]);
    try { localStorage.setItem(storePrefix + name, data.join(' ').replaceAll('|','\n')); } catch {}
  } else {
    console.log(line);
    if (line.startsWith('Error:')) fail('The game stopped. Reload to try again.');
  }
}

async function launch() {
  const response = await fetch(canvas.dataset.src);
  if (!response.ok) throw Error('Game download failed');
  const length = Number(response.headers.get('content-length'));
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    chunks.push(value);
    bytes += value.length;
    if (length) progress.value = bytes / length;
  }
  const data = new Uint8Array(await new Blob(chunks).arrayBuffer());
  statusText.textContent = 'Starting LÖVE…';
  const options = {
    locateFile: path => path === 'love.wasm' ? path + '?v=' + version : path,
    canvas, arguments: ['./game.love'], INITIAL_MEMORY: 128 * 1024 * 1024,
    print: output, printErr: console.warn,
    onAbort: () => fail('Could not start LÖVE. Check that WebGL is enabled.'),
    preRun: [() => {
      // Choose a fixed output for both orientations. The world can scale
      // independently without reallocating the browser's drawing buffer.
      const touch = navigator.maxTouchPoints > 0 || matchMedia('(pointer: coarse)').matches;
      const pixels = (touch ? Math.max(innerWidth, innerHeight) : canvas.getBoundingClientRect().width)
        * devicePixelRatio;
      // Match the world's quarter-density steps so the full-size pass can
      // draw directly to the canvas. Phones keep a single rotation-safe size.
      if (pixels > 960) {
        const width = touch ? 1920 : Math.min(1920, Math.ceil(pixels / 240) * 240);
        options.FS_createDataFile('/', 'hd-display', encoder.encode(String(width)), true, false, true);
      }
      options.FS_createDataFile('/', 'game.love', data, true, false, true);
      options.FS_createDataFile('/', 'controls', controls, true, false, true);
      for (const name of ['leaderboard-v2.txt', 'volume.txt', 'park-v2.txt', 'unlocks.txt', 'prompts.txt']) {
        let value = '';
        try { value = localStorage.getItem(storePrefix + name) || ''; } catch {}
        if (name === 'prompts.txt') padLegend(value);
        options.FS_createDataFile('/', name, encoder.encode(value), true, false, true);
      }
    }]
  };
  requestAnimationFrame(pollPad);
  await Love(options);
}
canvas.addEventListener('webglcontextlost', () => fail('Graphics connection lost. Reload to play.'));
launch().catch(error => {
  console.error(error);
  fail('Unable to load the game. Check your connection and WebGL support.');
});
