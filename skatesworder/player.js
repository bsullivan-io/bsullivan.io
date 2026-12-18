'use strict';

const body = document.body;
const canvas = document.querySelector('#canvas');
const touch = document.querySelector('#touch');
const full = document.querySelector('#full');
const music = document.querySelector('audio');
const statusText = document.querySelector('#status');
const progress = document.querySelector('progress');
const storePrefix = 'skatesworder.';
const controls = new Uint8Array(512);
const encoder = new TextEncoder();
const pointers = new Map();
let padKeys = new Set();
let taps = [];
let mode = 'keyboard';

// A tap can start and end between two game frames. Keep the press until
// the Lua side acknowledges it, separately from currently held inputs.
function publish() {
  const held = new Set([...padKeys, ...Array.from(pointers.values(), b => b.dataset.key)]);
  const message = mode + ':' + [...held].join(' ') + ':' + taps.join(' ') + '\n';
  encoder.encodeInto(message, controls);
  body.dataset.mode = mode;
}

function press(key) {
  if (taps.length < 32) taps.push(key);
  publish();
}

function release(id) {
  const button = pointers.get(id);
  pointers.delete(id);
  if (button && ![...pointers.values()].includes(button)) button.classList.remove('held');
  publish();
}

function setTouch(enabled) {
  for (const id of pointers.keys()) release(id);
  body.classList.toggle('touch', enabled);
  touch.setAttribute('aria-pressed', enabled);
  mode = enabled ? 'touch' : 'keyboard';
  publish();
}
setTouch(matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0);
touch.onclick = () => setTouch(!body.classList.contains('touch'));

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
  if (body.dataset.scene === 'play' || e.button !== 0) return;
  const rect = canvas.getBoundingClientRect();
  const x = Math.floor((e.clientX - rect.left) * 960 / rect.width);
  const y = Math.floor((e.clientY - rect.top) * 540 / rect.height);
  if (e.pointerType === 'touch') mode = 'touch';
  press('@' + x + ',' + y);
};

function clearInput() {
  for (const id of pointers.keys()) release(id);
  padKeys.clear();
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
  if (['Space','ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Tab','F3','Enter'].includes(e.code)) e.preventDefault();
  if (e.code === 'KeyF' && !e.repeat && !full.hidden) fullscreen();
  mode = 'keyboard';
  publish();
}, true);
document.addEventListener('contextmenu', e => e.preventDefault());

// Use physical positions from the standard Gamepad layout, independent of
// printed button labels. D-pad steering overrides analog drift.
function pollPad() {
  let list;
  try { list = navigator.getGamepads?.() || []; }
  catch { return; } // the embedding page may disallow the Gamepad API
  const pad = Array.from(list).find(p => p && p.connected);
  const next = new Set();
  if (pad && !document.hidden && document.hasFocus()) {
    const held = i => pad.buttons[i]?.pressed || pad.buttons[i]?.value > 0.5;
    const rawNintendo = !pad.mapping && /8bitdo pro 2|switch pro controller/i.test(pad.id);
    const face = rawNintendo ? ['escape','space',null,'w'] : ['space','escape','w'];
    face.forEach((key, i) => { if (key && held(i)) next.add(key); });
    if (held(8) || held(9)) next.add(body.dataset.scene === 'end' ? 'r' : 'p');
    if (held(6)) next.add('q');
    if (held(7)) next.add('e');
    if (held(4)) next.add('[');
    if (held(5)) next.add(']');
    function axis(a, b, value, low, high) {
      if (held(a) || held(b)) {
        if (held(a)) next.add(low);
        if (held(b)) next.add(high);
      } else if (value < -(padKeys.has(low) ? .32 : .5)) next.add(low);
      else if (value > (padKeys.has(high) ? .32 : .5)) next.add(high);
    }
    axis(14, 15, pad.axes[0], 'left', 'right');
    axis(12, 13, pad.axes[1], 'up', 'down');
  }
  if (next.size !== padKeys.size || [...next].some(k => !padKeys.has(k))) {
    const before = padKeys;
    padKeys = next;
    if (next.size) {
      mode = 'pad';
      if (!unlocked && music.paused && music.src) {
        music.play().catch(() => { if (!unlocked) document.querySelector('#sound').hidden = false; });
      }
    }
    for (const key of next) if (!before.has(key)) press(key);
    publish();
  }
  if (!pad && mode === 'pad') {
    mode = body.classList.contains('touch') ? 'touch' : 'keyboard';
    publish();
  }
  requestAnimationFrame(pollPad);
}

// Browsers can defer sound until the first user gesture.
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
  if (gainNode?.context.state === 'suspended') gainNode.context.resume();
  playMusic();
}
for (const event of ['pointerdown','touchend','keydown']) window.addEventListener(event, unlock, true);
music.onended = () => press('ended');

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
    body.dataset.scene = line.slice(10);
    for (const id of pointers.keys()) release(id);
  } else if (line.startsWith('web:gain ')) {
    setGain(Number(line.slice(9)));
  } else if (line.startsWith('web:track ')) {
    const [,gain,...title] = line.split(' ');
    music.src = 'music/' + encodeURIComponent(title.join(' ')) + '.mp3';
    setGain(Number(gain));
    playMusic();
  } else if (line.startsWith('web:save ')) {
    const [,name,...data] = line.split(' ');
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
    canvas, arguments: ['./game.love'], INITIAL_MEMORY: 128 * 1024 * 1024,
    print: output, printErr: console.warn,
    onAbort: () => fail('Could not start LÖVE. Check that WebGL is enabled.'),
    preRun: [() => {
      options.FS_createDataFile('/', 'game.love', data, true, false, true);
      options.FS_createDataFile('/', 'controls', controls, true, false, true);
      for (const name of ['leaderboard.txt', 'volume.txt']) {
        let value = '';
        try { value = localStorage.getItem(storePrefix + name) || ''; } catch {}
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
