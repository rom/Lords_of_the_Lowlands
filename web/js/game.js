// In-game client: receives snapshots, interpolates, handles input and HUD.
import { el, $, clamp, lerp, fmtTime, TEAM, RES_NAMES, iso } from './util.js';
import { Renderer } from './render.js';
import { iconCanvas, techIcon, cmdIcon, resIcon, statIcon, romanNum, RES_COLORS } from './sprites.js';
import { sfx, playMusic, audioSettings, saveAudio } from './audio.js';
import { manualBox } from './manual.js';
import { t as tr, N_, liveText } from './i18n.js';
import { say } from './messages.js';

// kindIcon is techIcon plus icons for the map-specific technology kinds
// (farming, fishing, navy, mining) that techIcon draws as a blank tile.
function kindIcon(kind, age, size = 44) {
  const extra = { farm: '#6a7a2a', fish: '#2a5a7a', naval: '#24466e', mining: '#5a4a3a' }[kind];
  if (!extra) return techIcon(kind, age, size);
  const cv = document.createElement('canvas');
  cv.width = size * 2; cv.height = size * 2;
  const c = cv.getContext('2d'); c.scale(2, 2);
  const g = c.createLinearGradient(0, 0, 0, size);
  g.addColorStop(0, extra); g.addColorStop(1, '#141210');
  c.fillStyle = g; c.fillRect(0, 0, size, size);
  c.translate(size / 2, size / 2); c.scale(size / 44, size / 44);
  c.strokeStyle = '#f0e2c0'; c.fillStyle = '#f0e2c0'; c.lineWidth = 2.5; c.lineCap = 'round'; c.lineJoin = 'round';
  switch (kind) {
    case 'farm': // wheat sheaf
      for (const a of [-0.35, 0, 0.35]) { c.save(); c.rotate(a); c.beginPath(); c.moveTo(0, 12); c.lineTo(0, -6); c.stroke();
        for (let i = 0; i < 4; i++) { c.beginPath(); c.ellipse(0, -8 + i * 4, 2.2, 3.2, 0, 0, 7); c.fill(); } c.restore(); }
      break;
    case 'fish':
      c.beginPath(); c.ellipse(-2, 0, 10, 6, 0, 0, 7); c.fill();
      c.beginPath(); c.moveTo(7, 0); c.lineTo(13, -6); c.lineTo(13, 6); c.closePath(); c.fill();
      c.fillStyle = extra; c.beginPath(); c.arc(-7, -1.5, 1.6, 0, 7); c.fill();
      break;
    case 'naval': // anchor
      c.beginPath(); c.arc(0, -9, 3, 0, 7); c.stroke();
      c.beginPath(); c.moveTo(0, -6); c.lineTo(0, 11); c.moveTo(-6, -2); c.lineTo(6, -2); c.stroke();
      c.beginPath(); c.arc(0, 2, 10, 0.25 * Math.PI, 0.75 * Math.PI); c.stroke();
      break;
    case 'mining': // pick over ore
      c.beginPath(); c.moveTo(-9, 10); c.lineTo(7, -6); c.stroke();
      c.beginPath(); c.moveTo(-2, -11); c.quadraticCurveTo(8, -12, 13, -3); c.stroke();
      c.beginPath(); c.moveTo(-12, 12); c.lineTo(-4, 6); c.lineTo(4, 12); c.closePath(); c.fill();
      break;
  }
  return cv;
}

// hkName renders a hotkey for display.
function hkName(k) { return k === 'delete' ? tr('Del') : k === 'escape' ? 'Esc' : k.toUpperCase(); }

const CLASSES = { worker: N_('Worker'), infantry: N_('Infantry'), ranged: N_('Ranged'), mounted: N_('Mounted'), siege: N_('Siege'), naval: N_('Naval'), fisher: N_('Fisher'), animal: N_('Animal') };
const CHANNELS = { room: N_('All'), team: N_('Team'), global: N_('Global'), whisper: N_('Whisper') };
// small resource icons for tooltips and the info panel (cached data URLs)
const RES_URL = [];
function resIconURL(i) {
  if (!RES_URL[i]) { const c = document.createElement('canvas'); c.width = c.height = 32; const x = c.getContext('2d'); resIcon(x, i, 16, 16, 30); RES_URL[i] = c.toDataURL('image/png'); }
  return RES_URL[i];
}
// HUD icon canvases: drawn once per kind/type/era/team, then copied
const ICONS = new Map();
function hudIcon(kind, type, def, era, team, theme, size) {
  const key = kind + '|' + type + '|' + era + '|' + team + '|' + theme + '|' + size;
  let m = ICONS.get(key);
  if (!m) { m = iconCanvas(kind, type, def, era, team, theme, size); if (ICONS.size > 300) ICONS.clear(); ICONS.set(key, m); }
  const c = document.createElement('canvas'); c.width = m.width; c.height = m.height;
  c.getContext('2d').drawImage(m, 0, 0);
  return c;
}
function chip(kind, text, title) { return el('span', { class: 'chip', title }, el('img', { src: kind.startsWith('res') ? resIconURL(+kind.slice(3)) : statIcon(kind), alt: '' }), el('span', { text })); }
function hpClass(h) { return h > 0.5 ? '' : h > 0.25 ? ' mid' : ' low'; }
const ECO = ['house', 'granary', 'lumber_camp', 'mining_camp', 'farm', 'dock', 'town_center', 'generator'];
const MIL = ['barracks', 'range', 'stable', 'workshop', 'academy', 'tower'];
// sound of gathering each resource
const WORK_SFX = { tree: 'chop', stone: 'mine', gold: 'mineGold', crystal: 'mineCrystal', berry: 'forage', farm: 'farm', fish: 'fish', carcass: 'butcher' };
// sound of each projectile hitting
const IMPACT_SFX = { arrow: 'impactWood', bolt: 'impactWood', stone: 'impactFlesh', boulder: 'impactBlast', grenade: 'impactBlast',
  cannonball: 'impactBlast', shell: 'impactBlast', rocket: 'impactBlast', missile: 'impactBlast', plasma: 'impactEnergy', laser: 'impactEnergy' };
const KEYS = ['q', 'w', 'e', 'r', 't', 'a', 's', 'd', 'f', 'g', 'z', 'x', 'c', 'v', 'b'];
// Direct build hotkeys (Shift + letter) while workers are selected.
const BUILD_KEYS = { e: 'house', g: 'granary', l: 'lumber_camp', n: 'mining_camp', f: 'farm', d: 'dock', c: 'town_center', p: 'generator',
  b: 'barracks', r: 'range', s: 'stable', k: 'workshop', y: 'academy', t: 'tower' };

// Every shortcut, grouped for the help screen (? / F1).
export const SHORTCUTS = [
  [N_('General'), [
    ['? / F1', N_('Show or hide this help')],
    ['F10', N_('Game menu')],
    [N_('F2  or  Y'), N_('Your tech tree (click a technology to research it)')],
    ['F4', N_('User manual and FAQ')],
    ['Esc', N_('Cancel placement / back / close window / clear selection')],
    ['Enter', N_('Open chat (Tab switches All / Team / Global)')],
    ['Ctrl+S', N_('Quick save (registered players)')],
    ['Shift+M', N_('Mute / unmute sound')],
  ]],
  [N_('Camera'), [
    [N_('Arrow keys / screen edge'), N_('Scroll the map')],
    [N_('Mouse wheel  or  + / −'), N_('Zoom in / out')],
    ['0', N_('Reset zoom')],
    [N_('Space'), N_('Jump to the latest attack alert')],
    [N_('Backspace'), N_('Centre on the selection')],
    [N_('Minimap click / drag'), N_('Move the camera (right-click: move units)')],
  ]],
  [N_('Selection'), [
    [N_('Click / drag'), N_('Select (Shift adds or removes)')],
    [N_('Double-click'), N_('Select all visible units of that type')],
    ['H', N_('Select & centre on the town centre (Shift+H cycles)')],
    ['.', N_('Next idle worker (Ctrl+. selects all idle workers)')],
    [',', N_('Next idle military unit (Ctrl+, selects all)')],
    ['M', N_('Select all military units')],
    ['Ctrl+A', N_('Select all your units')],
    ['Ctrl+1…9', N_('Store selection as group')],
    ['Shift+1…9', N_('Add selection to group')],
    ['1…9', N_('Recall group (twice: centre on it)')],
  ]],
  [N_('Orders'), [
    [N_('Right-click'), N_('Move / gather / attack / build / repair; set rally point')],
    ['A', N_('Attack-move')],
    ['S', N_('Stop')],
    ['Del', N_('Delete selection (buildings ask first)')],
    ['Q W E R T …', N_('Command buttons in panel order (shown on each button)')],
    [N_('Shift + train key'), N_('Train 5 at once')],
  ]],
  [N_('Building (workers selected)'), [
    ['Q / W', N_('Economy / military build page')],
    ['Shift+E  G  L  N  F  D  C  P', N_('House, granary, lumber camp, mining camp, farm, dock, town centre, generator')],
    ['Shift+B  R  S  K  Y  T', N_('Barracks, range, stable, workshop, academy, tower')],
    [N_('Shift+click when placing'), N_('Place several')],
  ]],
];

export class GameClient {
  constructor(app, start) {
    this.app = app;
    this.net = app.net;
    this.defs = app.defs;
    this.you = start.you;
    this.map = start.map;
    this.level = start.level;
    this.players = start.players;
    this.ents = new Map();
    this.sel = new Set();
    this.groups = {};
    this.snap = null;
    this.snapT = performance.now();
    this.fog = null;
    this.res = [0, 0, 0, 0, 0];
    this.age = start.map.startAge || 0;
    this.menuPage = 'main';
    this.mouse = { x: -1, y: -1, in: false };
    this.keys = new Set();
    this.events = [];
    this.lastFrame = performance.now();
    this.over = false;
    this.spectator = start.you === -1;
    this.alerts = [];

    this.root = $('#game');
    this.cv = $('#view');
    this.r = new Renderer(this.cv);
    this.r.defs = this.defs;
    this.r.setMap(this.map);
    this.r.centerOn(start.cam[0], start.cam[1]);
    this.mini = $('#minimap');
    this.buildHUD();
    this.root.classList.toggle('spectator', this.spectator);
    if (this.spectator) { this.r.zoom = 0.85; this.nextPan = 0; }
    this.bind();
    playMusic(this.defs.ages[this.age].era);
    this.toast(`${say(this.level.name)} — ${objectiveText(this.level.objective, this.defs, this.map.maxAge)}`, 6000);
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.dead = true;
    this.root.classList.remove('spectator');
    for (const [t, f, o] of this.handlers) t.removeEventListener(f, o);
    this.root.classList.add('hidden');
  }

  // --------------------------------------------------------- network
  onSnap(s) {
    const now = performance.now();
    this.snap = s;
    this.snapT = now;
    this.res = s.res; this.pop = s.pop; this.cap = s.cap;
    const age = this.spectator ? Math.max(0, ...s.players.map(p => p.g)) : s.age;
    if (age !== this.age) { this.age = age; playMusic(this.defs.ages[this.age].era); this.menuDirty = true; }
    this.techs = new Set(s.techs || []);
    if (this.modal === 'tech' && now - (this.techT || 0) > 1000) this.techTree(true);
    this.players = s.players;
    const seen = new Set();
    for (const v of s.ents) {
      seen.add(v.i);
      let e = this.ents.get(v.i);
      if (!e) {
        e = { ...v, px: v.x, py: v.y, rx: v.x, ry: v.y, def: this.defOf(v), vrt: (v.i * 7919) % 6 };
        e.v = e.vrt;
        this.ents.set(v.i, e);
      } else {
        e.px = e.rx; e.py = e.ry;
        Object.assign(e, v);
        if (!('q' in v)) e.q = undefined;
        if (!('p' in v)) e.p = 0;
        if (!('b' in v)) e.b = false;
        if (!('c' in v)) e.c = 0;
        if (!('r' in v)) e.r = 0; // food is resource 0 and is omitted: never keep a stale load
        if (!('wr' in v)) e.wr = 0;
        if (!('rl' in v)) e.rl = undefined;
        e.def = this.defOf(v);
      }
      e.prog = e.p || 0;
      e.hp = e.h;
    }
    // Keyframes list everything; deltas leave out unchanged resources, which
    // stay until a keyframe drops them or the server reports them used up.
    for (const [id, e] of this.ents) if (!seen.has(id) && (s.key || e.k !== 2)) { this.ents.delete(id); this.sel.delete(id); }
    for (const id of s.gone || []) { this.ents.delete(id); this.sel.delete(id); }
    if (s.fog) {
      const n = this.map.w * this.map.h;
      const out = new Uint8Array(n);
      let i = 0;
      for (const part of s.fog.split(',')) {
        if (!part) continue;
        const st = part.charCodeAt(0) - 48, c = parseInt(part.slice(1), 10);
        out.fill(st, i, Math.min(n, i + c)); i += c;
      }
      this.fog = out; this.fogDirty = true;
    }
    for (const ev of s.ev || []) this.onEvent(ev);
    this.hudDirty = true;
  }

  defOf(v) {
    if (v.k === 0) return this.defs.units[v.t];
    if (v.k === 1) return this.defs.buildings[v.t];
    return this.defs.resources[v.t] || this.defs.resources.carcass;
  }

  // impactLater plays the sound of a projectile landing, when it lands.
  impactLater(ev, p) {
    const s = IMPACT_SFX[p] || (p === 'bullet' ? (Math.random() < 0.25 ? 'ricochet' : 'impactFlesh') : 'impactEnergy');
    const land = () => {
      if (this.dead) return;
      const [sx, sy] = this.r.toScreen(ev.tx ?? ev.x, ev.ty ?? ev.y);
      if (sx < -80 || sx > this.r.W + 80 || sy < -80 || sy > this.r.H + 80) return; // only audible on screen
      sfx(s, clamp(sx / this.r.W * 2 - 1, -1, 1), 0.5);
    };
    setTimeout(land, Math.max(0, (ev.d || 0.2) * 1000));
  }

  onEvent(ev) {
    this.r.addEvent(ev, this.defs);
    const [sx, sy] = this.r.toScreen(ev.x, ev.y);
    const on = sx > -50 && sx < this.r.W + 50 && sy > -50 && sy < this.r.H + 50;
    const pan = clamp(sx / this.r.W * 2 - 1, -1, 1);
    const vol = on ? 1 : clamp(1 - Math.hypot(sx - this.r.W / 2, sy - this.r.H / 2) / 1500, 0, 0.5);
    const mine = ev.o === this.you;
    const era = ev.o >= 0 ? (this.defs.ages[this.ageOf(ev.o)] || {}).era : 'stone';
    switch (ev.k) {
      case 'shot': {
        const p = ev.p;
        const s = p === 'arrow' || p === 'bolt' ? 'arrow' : p === 'stone' || p === 'boulder' || p === 'grenade' ? 'sling'
          : p === 'bullet' ? (this.ageOf(ev.o) < 11 ? 'musket' : 'bullet') : p === 'cannonball' || p === 'shell' ? 'cannon'
            : p === 'rocket' || p === 'missile' ? 'rocket' : p === 'plasma' ? 'plasma' : 'laser';
        sfx(s, pan, vol * 0.7, era);
        this.impactLater(ev, p);
        break;
      }
      case 'melee': sfx(ev.p && (ev.p.startsWith('worker') || this.defs.units[ev.p]?.class === 'animal') ? 'punch' : 'clash', pan, vol * 0.7); break;
      case 'work': sfx(WORK_SFX[ev.p] || 'forage', pan, vol * 0.45, era); break;
      case 'hammer': sfx('hammer', pan, vol * 0.45, era); break;
      case 'death': sfx(this.defs.units[ev.p]?.class === 'animal' ? 'animal' : 'death', pan, vol * 0.6); break;
      case 'collapse': sfx('collapse', pan, vol); break;
      case 'boom': sfx('boom', pan, vol * 0.8); break;
      case 'built': if (mine) { sfx('built', pan, 0.8); } break;
      case 'trained': if (mine) sfx('trained', pan, 0.5); break;
      case 'tech': if (mine) { sfx('tech'); this.toast(tr('Researched {tech}', { tech: tr(this.defs.techs[ev.p]?.name || ev.p) })); } break;
      case 'age': if (mine) { sfx('age'); this.toast(tr('You have advanced to the {age}!', { age: tr(this.defs.ages[ev.d].name) }), 5000); } else this.toast(tr('{player} advanced to the {age}', { player: this.pname(ev.o), age: tr(this.defs.ages[ev.d].name) })); break;
      case 'alert': if (mine) {
        sfx(ev.d ? 'alertBuilding' : 'alert', 0, 1, era);
        const what = ev.p && ev.d ? (this.defs.buildingNames[ev.p]?.[era] || this.defs.buildings[ev.p]?.name) : null;
        this.toast(what ? tr('Your {building} is under attack!', { building: tr(what) }) : tr('Your units are under attack!')); this.alertAt = { x: ev.x, y: ev.y }; this.alerts.push({ x: ev.x, y: ev.y, t: performance.now() / 1000 }); } break;
      case 'place': if (mine) sfx('place', pan, 0.6); break;
      case 'defeated': this.toast(tr('{player} has been defeated.', { player: this.pname(ev.o) }), 5000); break;
    }
  }

  ageOf(o) { return o >= 0 && this.players[o] ? this.players[o].g : this.age; }
  pname(o) { return this.players[o] ? this.players[o].n : tr('Someone'); }

  onEnd(m) {
    this.over = true;
    this.result = m;
    sfx(this.showEnd() ? 'victory' : 'defeat');
  }

  // showEnd shows the results and tells whether the player won.
  showEnd() {
    const m = this.result;
    const me = m.results.find(r => r.player === this.you);
    const won = me && me.won;
    const tbl = el('table', { class: 'results' },
      el('tr', {}, ...[N_('Player'), N_('Score'), N_('Age'), N_('Kills'), N_('Lost'), N_('Gathered'), N_('Techs'), ''].map(h => el('th', { text: tr(h) }))),
      ...m.results.map(r => el('tr', { class: r.player === this.you ? 'me' : '' },
        el('td', {}, el('span', { class: 'swatch', style: `background:${TEAM[r.player]}` }), ' ' + r.name),
        el('td', { text: r.score }), el('td', { text: tr(this.defs.ages[r.age].name) }), el('td', { text: r.kills }),
        el('td', { text: r.lost }), el('td', { text: r.gathered }), el('td', { text: r.techs }), el('td', { text: r.won ? '🏆' : '' }))));
    const box = el('div', { class: 'endbox panel' },
      el('h1', { text: won ? tr('Victory!') : tr('Defeat') }),
      el('p', { text: won ? tr('Your people will remember this day.') : tr('Your civilisation has fallen.') }),
      tbl,
      el('button', { class: 'btn', text: tr('Return to Menu'), onclick: () => this.app.leaveGame() }));
    this.hideTip(); this.modal = 'end';
    $('#overlay').replaceChildren(box);
    $('#overlay').classList.remove('hidden');
    return won;
  }

  // relang redraws the HUD and the open window after a change of language.
  relang() {
    this.resTitles();
    this.hudAge = -1; this.scoreKey = '';
    this.menuDirty = this.hudDirty = true;
    const kind = this.modal;
    if (kind === 'end') this.showEnd();
    else if (kind === 'tech') this.techTree(true);
    else if (kind === 'dialog') this.ask(this.asked, $('#overlay input')?.value);
    else if (kind === 'menu') this.gameMenu();
    else if (kind === 'help') { this.modal = null; this.helpOverlay(); }
  }

  send(cmd) { if (!this.spectator) this.app.sendCmd(cmd); }

  // --------------------------------------------------------- HUD
  buildHUD() {
    const bar = $('#resbar');
    this.chatCh = 'room';
    bar.replaceChildren();
    this.resEls = [];
    for (let i = 0; i < 6; i++) {
      const c = el('canvas', { width: 44, height: 44, class: 'ricon' });
      const ctx = c.getContext('2d'); ctx.scale(2, 2); resIcon(ctx, i, 11, 11, 20);
      const v = el('span', { class: 'rval', text: '0' });
      const item = el('div', { class: 'res r' + i }, c, v);
      if (i === 4) item.classList.add('energy');
      this.resEls.push({ item, v });
      bar.append(item);
    }
    this.resTitles();
    this.ageNum = el('span', { class: 'agenum' });
    this.ageTxt = el('span', { class: 'agetxt' });
    this.ageEl = el('div', { class: 'agename' }, this.ageNum, this.ageTxt);
    this.timeEl = el('div', { class: 'clock' });
    bar.append(this.ageEl, this.timeEl);
    this.hudAge = -1; this.scoreKey = '';
    this.scoreEl = $('#pscores');
    this.selEl = $('#selinfo');
    this.cmdEl = $('#commands');
    this.tip = $('#tooltip');
    document.body.append(this.tip); // not inside #game, so it can show above windows
    this.chatLog = $('#gamechat');
    this.chatIn = $('#chatinput');
    $('#overlay').classList.add('hidden');
    this.root.classList.remove('hidden');
    this.r.resize();
  }

  resTitles() {
    this.resEls.forEach((r, i) => { r.item.title = i < 5 ? tr(RES_NAMES[i]) : tr('Population (units / housing)'); });
    liveText($('#chatch'), () => tr(CHANNELS[this.chatCh]));
  }

  updateHUD() {
    const pop = this.pop || 0, cap = this.cap || 0;
    const vals = [...this.res.map(v => String(v)), `${pop}/${cap}`];
    vals.forEach((v, i) => { const r = this.resEls[i]; if (r.v.textContent !== v) r.v.textContent = v; });
    const showE = this.age >= 10 || this.res[4] > 0;
    if (this.showE !== showE) { this.showE = showE; this.resEls[4].item.style.display = showE ? '' : 'none'; }
    const popEl = this.resEls[5].item;
    popEl.classList.toggle('warn', cap - pop <= 2 && pop < cap);
    popEl.classList.toggle('full', pop >= cap && cap > 0);
    if (this.hudAge !== this.age) { // age badge and era theme of the HUD
      this.hudAge = this.age;
      const a = this.defs.ages[this.age];
      this.ageNum.textContent = romanNum(this.age + 1);
      this.ageTxt.textContent = tr(a.name);
      this.ageEl.title = `${tr(a.years)} — ${tr(a.desc)}`;
      this.root.dataset.era = a.era;
      this.tip.dataset.era = a.era;
      this.r.hudEra = a.era;
    }
    if (this.snap) { const tt = fmtTime(this.snap.time); if (this.timeEl.textContent !== tt) this.timeEl.textContent = tt; }
    if (this.players) {
      const key = this.players.map(p => `${p.n}|${p.s}|${p.g}|${p.d ? 1 : 0}|${p.c}`).join(';');
      if (key !== this.scoreKey) {
        this.scoreKey = key;
        this.scoreEl.replaceChildren(...this.players.map((p, i) => el('div', { class: 'srow' + (p.d ? ' dead' : '') + (i === this.you ? ' me' : ''), title: `${p.n}: ${this.defs.ages[p.g] ? tr(this.defs.ages[p.g].name) : ''}` },
          el('span', { class: 'swatch', style: `background:${TEAM[p.c]}` }), el('span', { class: 'sname', text: p.n }), el('b', { class: 'sscore', text: p.s }), el('span', { class: 'sage', text: romanNum(p.g + 1) }))));
      }
    }
    this.updateSelection();
  }

  selected() { return [...this.sel].map(id => this.ents.get(id)).filter(Boolean); }

  updateSelection() {
    const s = this.selected();
    const key = s.map(e => e.i + ':' + (e.q ? e.q.length : 0) + ':' + (e.p > 0 ? 1 : 0)).join(',') + '|' + this.menuPage + '|' + this.age + '|' + (this.techs ? this.techs.size : 0);
    // info panel (cheap) every update
    if (s.length === 0) { this.selEl.replaceChildren(el('div', { class: 'hint', text: tr('Select units with left click or drag. Right-click to command.') })); }
    else if (s.length === 1) this.selEl.replaceChildren(this.infoOne(s[0]));
    else {
      const wrap = el('div', { class: 'multi' });
      for (const e of s.slice(0, 40)) {
        const ic = e.k === 0 ? hudIcon('unit', e.t, e.def, e.def.era, e.o, this.map.theme, 30) : hudIcon(e.k === 1 ? 'building' : 'resource', e.t, e.def, e.k === 1 ? this.defs.ages[e.g || 0].era : '', e.o, this.map.theme, 30);
        ic.className = 'mini-ic'; ic.title = tr(e.def.name);
        const hb = el('div', { class: 'hpbar' + hpClass(e.hp) }, el('div', { style: `width:${Math.round(e.hp * 100)}%` }));
        wrap.append(el('div', { class: 'mcell', onclick: () => { this.sel = new Set([e.i]); this.hudDirty = true; } }, ic, hb));
      }
      const head = el('div', { class: 'mhead', text: s.length > 40 ? tr('{n} selected (showing 40)', { n: s.length }) : tr('{n} selected', { n: s.length }) });
      this.selEl.replaceChildren(head, wrap);
    }
    if (key !== this.cmdKey || this.menuDirty) {
      this.cmdKey = key; this.menuDirty = false;
      this.hideTip();
      this.cmdEl.replaceChildren(...this.commandButtons(s));
    }
    this.queueBadges(s);
  }

  // queue count and progress on train / advance buttons of the selected building
  queueBadges(s) {
    const b = s.length === 1 && s[0].k === 1 && s[0].o === this.you ? s[0] : null;
    const q = b && b.q && b.q.length ? b.q : null;
    if (!q && !this.qShown) return;
    this.qShown = !!q;
    const count = {}, prog = {};
    if (q) q.forEach((it, i) => { const k = it.u ? 'u:' + it.u : it.a ? 'a' : 't:' + it.t; count[k] = (count[k] || 0) + 1; if (i === 0) prog[k] = it.p || 0; });
    for (const btn of this.cmdEl.children) {
      const k = btn.dataset.q;
      if (!k) continue;
      const n = count[k] || 0;
      btn.classList.toggle('queued', n > 0);
      const qn = btn.querySelector('.qn'), bar = btn.querySelector('.qbar i');
      if (qn) qn.textContent = n > 1 ? String(n) : n ? '1' : '';
      if (bar) bar.style.width = (k in prog ? Math.round(prog[k] * 100) : 0) + '%';
    }
  }

  infoOne(e) {
    const d = e.def;
    let kind = e.k === 0 ? 'unit' : e.k === 1 ? 'building' : 'resource';
    const era = e.k === 1 ? this.defs.ages[e.g || 0].era : d.era;
    const ic = hudIcon(kind, e.t, d, era, e.o, this.map.theme, 64);
    ic.className = 'portrait';
    const frame = el('div', { class: 'pframe', style: `--tc:${e.o >= 0 ? TEAM[e.o] : '#b8a878'}` }, ic);
    const name = tr(e.k === 1 ? (this.defs.buildingNames[e.t][era] || d.name) : d.name);
    const owner = e.o >= 0 ? this.pname(e.o) : e.k === 2 ? tr('Resource') : tr('Wild animal');
    const lines = [];
    if (e.k !== 2) {
      const max = e.m || Math.round((d.hp || 1));
      lines.push(el('div', { class: 'hpbar big' + hpClass(e.hp) }, el('div', { style: `width:${Math.round(e.hp * 100)}%` }), el('span', { text: `${Math.round(e.hp * max)} / ${max}` })));
    }
    const chips = [];
    if (e.k === 0 && d.attack) chips.push(chip('attack', String(d.attack), tr('Attack')), chip('armor', `${Math.round((d.armor || 0) * 100)}%`, tr('Armour')), chip('range', String(d.range), tr('Range')));
    if (e.k === 0 && d.speed) chips.push(chip('speed', String(Math.round(d.speed * 10) / 10), tr('Speed')));
    if (e.k === 0 && e.c > 0) chips.push(chip('res' + (e.r || 0), `${e.c} ${tr(RES_NAMES[e.r || 0])}`, tr('Carrying')));
    if (e.k === 2 && d.res != null) chips.push(chip('res' + d.res, tr('{n} left', { n: e.a }), tr(RES_NAMES[d.res])));
    if (e.k === 1 && e.t === 'farm' && e.a) chips.push(chip('res0', tr('{n} left', { n: e.a }), tr('Food left')));
    if (e.k === 1 && e.p > 0) chips.push(chip('build', `${Math.round(e.p * 100)}%`, tr('Under construction')));
    if (chips.length) lines.push(el('div', { class: 'stats' }, ...chips));
    if (e.k === 1 && e.q && e.q.length) {
      const qd = el('div', { class: 'queue' });
      e.q.forEach((q, i) => {
        const c = q.u ? hudIcon('unit', q.u, this.defs.units[q.u], this.defs.units[q.u].era, e.o, this.map.theme, 30) : kindIcon(q.a ? 'age' : this.defs.techs[q.t]?.kind, q.a ? this.age + 2 : 0, 30);
        c.className = 'qitem'; c.title = tr('Click to cancel');
        const cell = el('div', { class: 'qcell', onclick: () => { this.send({ c: 'cancel', t: e.i, i }); sfx('click'); } }, c);
        if (i === 0) cell.append(el('div', { class: 'qprog' }, el('div', { style: `width:${Math.round(q.p * 100)}%` })));
        qd.append(cell);
      });
      lines.push(qd);
    }
    const cls = e.k === 0 ? tr(CLASSES[d.class] || '') : e.k === 1 ? tr('Building') : '';
    return el('div', { class: 'one' }, frame, el('div', { class: 'meta' }, el('div', { class: 'name', text: name }), el('div', { class: 'owner' }, el('span', { class: 'odot', style: `background:${e.o >= 0 ? TEAM[e.o] : '#b8a878'}` }), el('span', { text: owner + (cls ? ' · ' + cls : '') })), ...lines));
  }

  costText(c) {
    return c.map((v, i) => v > 0 ? `${v} ${tr(RES_NAMES[i])}` : null).filter(Boolean).join(', ') || tr('Free');
  }

  canAfford(c) { return c.every((v, i) => this.res[i] >= v); }

  button(icon, title, tipLines, onclick, opts = {}) {
    const b = el('button', { class: 'cmd' + (opts.disabled ? ' disabled' : '') + (opts.poor ? ' poor' : '') }, icon);
    if (opts.key) b.append(el('span', { class: 'hk', text: hkName(opts.key) }));
    if (opts.q) { b.dataset.q = opts.q; b.append(el('span', { class: 'qn' }), el('span', { class: 'qbar' }, el('i'))); }
    b.addEventListener('click', (ev) => { ev.stopPropagation(); this.hideTip(); if (opts.disabled) { sfx('error'); return; } sfx('click'); onclick(ev); });
    b.addEventListener('mouseenter', () => this.showTip(title, tipLines, b, opts.cost, opts.key));
    b.addEventListener('mouseleave', () => this.hideTip());
    b.dataset.key = opts.key || '';
    return b;
  }

  hideTip() { this.tipAnchor = null; this.tip.classList.add('hidden'); }

  // Tooltips never outlive their button: the panel is rebuilt often, which
  // removes the element without a mouseleave event.
  tipWatchdog() {
    if (!this.tipAnchor) return;
    const inOverlay = this.tipAnchor.closest && this.tipAnchor.closest('#overlay');
    if (!this.tipAnchor.isConnected || !this.tipAnchor.matches(':hover') || (!inOverlay && !$('#overlay').classList.contains('hidden'))) this.hideTip();
  }

  showTip(title, lines, anchor, cost, key) {
    this.tipAnchor = anchor;
    const kids = [el('b', { text: title })];
    if (cost) { // cost row with resource icons; what you cannot afford is tinted red
      const parts = cost.map((v, i) => v > 0 ? el('span', { class: 'tcost' + (this.res[i] < v ? ' short' : '') }, el('img', { src: resIconURL(i), alt: tr(RES_NAMES[i]) }), el('span', { text: String(v) })) : null).filter(Boolean);
      kids.push(el('div', { class: 'tcosts' }, ...(parts.length ? parts : [el('span', { class: 'tcost', text: tr('Free') })])));
    }
    kids.push(...lines.filter(Boolean).map(l => el('div', { text: l })));
    if (key) kids.push(el('div', { class: 'thk' }, el('span', { text: tr('Hotkey') + ' ' }), el('kbd', { text: hkName(key) })));
    this.tip.replaceChildren(...kids);
    this.tip.classList.remove('hidden');
    const r = anchor.getBoundingClientRect();
    this.tip.style.left = Math.max(8, Math.min(window.innerWidth - 280, r.left - 100)) + 'px';
    const above = r.top - this.tip.offsetHeight - 8;
    this.tip.style.top = (above >= 8 ? above : Math.min(window.innerHeight - this.tip.offsetHeight - 8, r.bottom + 8)) + 'px';
  }

  buildCost(id) {
    const d = this.defs.buildings[id];
    const f = id === 'house' ? 1 + 0.05 * this.age : 1 + 0.12 * this.age;
    const c = d.cost.map(v => Math.round(v * f));
    if (this.age < 2) { c[0] += c[3]; c[3] = 0; }
    return c;
  }

  commandButtons(s) {
    const own = s.filter(e => e.o === this.you);
    const out = [];
    let k = 0;
    const key = () => KEYS[k++];
    if (own.length === 0) return out;
    const workers = own.filter(e => e.k === 0 && e.def.class === 'worker');
    const units = own.filter(e => e.k === 0);
    if (workers.length && workers.length === units.length) {
      if (this.menuPage === 'main') {
        out.push(this.button(cmdIcon('build'), tr('Build Economy'), [tr('Houses, drop-off camps, farms, town centres')], () => { this.menuPage = 'eco'; this.menuDirty = true; }, { key: key() }));
        out.push(this.button(cmdIcon('military'), tr('Build Military'), [tr('Barracks, ranges, stables, workshops, academies, towers')], () => { this.menuPage = 'mil'; this.menuDirty = true; }, { key: key() }));
      } else {
        const list = this.menuPage === 'eco' ? ECO : MIL;
        for (const id of list) {
          const d = this.defs.buildings[id];
          if (d.age > this.map.maxAge) continue;
          if (id === 'dock' && !this.map.naval) continue;
          const era = this.defs.ages[this.age].era;
          const name = tr(this.defs.buildingNames[id][era] || d.name);
          const locked = d.age > this.age;
          const cost = this.buildCost(id);
          const ic = iconCanvas('building', id, d, era, this.you, this.map.theme, 44);
          out.push(this.button(ic, name, [locked ? tr('Requires {age}', { age: tr(this.defs.ages[d.age].name) }) : '', tr(d.desc)], () => this.startPlacing(id), { key: key(), disabled: locked, poor: !this.canAfford(cost), cost: locked ? null : cost }));
        }
        out.push(this.button(cmdIcon('back'), tr('Back'), [], () => { this.menuPage = 'main'; this.menuDirty = true; }, { key: 'escape' }));
        return out;
      }
    }
    if (units.length) {
      out.push(this.button(cmdIcon('amove'), tr('Attack Move'), [tr('Move and engage enemies on the way (A + click)')], () => { this.amoveMode = true; this.toast(tr('Click a destination to attack-move')); }, { key: 'a' }));
      out.push(this.button(cmdIcon('stop'), tr('Stop'), [tr('Halt current orders (S)')], () => this.send({ c: 'stop', ids: units.map(u => u.i) }), { key: 's' }));
      if (workers.length) out.push(this.button(cmdIcon('repair'), tr('Repair'), [tr('Right-click a damaged building with workers selected')], () => {}, {}));
      out.push(this.button(cmdIcon('delete'), tr('Delete'), [tr('Remove the selected units (Del)')], () => this.send({ c: 'delete', ids: units.map(u => u.i) }), { key: 'delete' }));
      return out;
    }
    const b = own.find(e => e.k === 1);
    if (!b) return out;
    if (b.p > 0) {
      out.push(this.button(cmdIcon('delete'), tr('Cancel Construction'), [tr('Refunds 75% of the cost')], () => this.send({ c: 'cancel', t: b.i, i: 0 }), { key: 'escape' }));
      return out;
    }
    for (const cls of b.def.trains || []) {
      const uid = bestUnit(this.defs, cls, this.age);
      if (!uid) continue;
      const u = this.defs.units[uid];
      const ic = iconCanvas('unit', uid, u, u.era, this.you, this.map.theme, 44);
      out.push(this.button(ic, tr('Train {unit}', { unit: tr(u.name) }), [tr('HP {hp} · Attack {attack} · Range {range} · Pop {pop}', u), tr(u.desc), tr('Shift-click: train 5')],
        (ev) => this.send({ c: 'train', t: b.i, w: cls, i: ev.shiftKey ? 5 : 1 }), { key: key(), poor: !this.canAfford(u.cost), cost: u.cost, q: 'u:' + uid }));
    }
    if (b.t === 'town_center' && this.age < this.map.maxAge) {
      const next = this.defs.ages[this.age + 1];
      const queued = b.q && b.q.some(q => q.a);
      out.push(this.button(techIcon('age', this.age + 2), tr('Advance to {age}', { age: tr(next.name) }), [`${tr(next.years)} — ${tr(next.desc)}`], () => this.send({ c: 'research', t: b.i, w: 'age' }), { key: key(), disabled: queued, poor: !this.canAfford(next.advanceCost), cost: next.advanceCost, q: 'a' }));
    }
    if (b.def.research) {
      const ids = Object.values(this.defs.techs).filter(t => t.age <= this.age && !this.techs.has(t.id) && !(b.q || []).some(q => q.t === t.id)
        && (!t.mapTypes || t.mapTypes.includes(this.map.mapType)))
        .sort((a, c) => a.age - c.age || a.kind.localeCompare(c.kind));
      const seenKind = new Set();
      for (const t of ids) {
        if (seenKind.has(t.kind)) continue; // show next tech of each kind
        seenKind.add(t.kind);
        out.push(this.button(kindIcon(t.kind, t.age), tr(t.name), [tr(t.desc), tr('Requires {age}', { age: tr(this.defs.ages[t.age].name) })], () => this.send({ c: 'research', t: b.i, w: t.id }), { key: key(), poor: !this.canAfford(t.cost), cost: t.cost, q: 't:' + t.id }));
      }
    }
    out.push(this.button(cmdIcon('delete'), tr('Delete Building'), [tr('Destroys this building')], () => this.ask(() => [tr('Delete building?'), tr('{building} will be destroyed. This cannot be undone.', { building: tr(b.def.name) }), tr('Delete'), () => this.send({ c: 'delete', ids: [b.i] }), { danger: true }]), { key: 'delete' }));
    return out;
  }

  startPlacing(id) {
    const d = this.defs.buildings[id];
    if (!this.canAfford(this.buildCost(id))) { sfx('error'); this.toast(tr('Not enough resources')); }
    this.placing = { type: id, size: d.size };
  }

  placementOK(tx, ty, size, type) {
    const { w, h } = this.map;
    if (tx < 0 || ty < 0 || tx + size > w || ty + size > h) return false;
    if (type === 'dock') {
      let water = 0;
      for (let y = ty - 1; y <= ty + size; y++) for (let x = tx - 1; x <= tx + size; x++) {
        const edge = x === tx - 1 || x === tx + size || y === ty - 1 || y === ty + size;
        if (edge && x >= 0 && y >= 0 && x < w && y < h && this.r.tiles[y * w + x] === 3) water++;
      }
      if (water < 2) return false;
    }
    for (let y = ty; y < ty + size; y++) for (let x = tx; x < tx + size; x++) {
      const t = this.r.tiles[y * w + x];
      if (t === 3 || t === 4 || t === 5) return false;
      if (this.fog && this.fog[y * w + x] === 0) return false;
    }
    for (const e of this.ents.values()) {
      if (e.k === 1) {
        const s = e.def.size, x0 = Math.round(e.x - s / 2), y0 = Math.round(e.y - s / 2);
        if (tx < x0 + s && tx + size > x0 && ty < y0 + s && ty + size > y0) return false;
      } else if (e.k === 2 && e.t !== 'carcass') {
        const x = Math.floor(e.x), y = Math.floor(e.y);
        if (x >= tx && x < tx + size && y >= ty && y < ty + size) return false;
      }
    }
    return true;
  }

  toast(msg, ms = 3000) {
    const t = el('div', { class: 'toast', text: msg });
    $('#toasts').append(t);
    setTimeout(() => t.classList.add('fade'), ms - 500);
    setTimeout(() => t.remove(), ms);
    while ($('#toasts').children.length > 4) $('#toasts').firstChild.remove();
  }

  chat(m) {
    const line = el('div', { class: 'cline ' + m.ch },
      el('span', { class: 'cfrom', text: (m.ch !== 'room' && CHANNELS[m.ch] ? `[${tr(CHANNELS[m.ch])}] ` : '') + m.from + ': ' }),
      el('span', { text: m.text }));
    this.chatLog.append(line);
    while (this.chatLog.children.length > 8) this.chatLog.firstChild.remove();
    setTimeout(() => line.classList.add('fade'), 15000);
    if (m.from !== this.app.me.name) sfx('chat');
  }

  // --------------------------------------------------------- input
  bind() {
    this.handlers = [];
    const on = (t, ev, f, o) => { t.addEventListener(ev, f, o); this.handlers.push([t, ev, f]); };
    on(window, 'resize', () => this.r.resize());
    on(this.cv, 'contextmenu', (e) => e.preventDefault());
    on(this.cv, 'mousedown', (e) => this.mouseDown(e));
    on(window, 'mousemove', (e) => this.mouseMove(e));
    on(window, 'mouseup', (e) => this.mouseUp(e));
    on(this.cv, 'dblclick', (e) => this.dblClick(e));
    on(this.cv, 'wheel', (e) => { e.preventDefault(); this.r.setZoom(this.r.zoom * (e.deltaY < 0 ? 1.1 : 0.9), e.offsetX, e.offsetY); }, { passive: false });
    on(this.cv, 'mouseleave', () => { this.mouse.in = false; });
    on(window, 'keydown', (e) => this.keyDown(e));
    on(window, 'keyup', (e) => this.keys.delete(e.key.toLowerCase()));
    on(window, 'blur', () => this.keys.clear());
    on(window, 'mousedown', () => this.hideTip(), { capture: true });
    on(this.mini, 'mousedown', (e) => this.miniClick(e));
    on(this.mini, 'contextmenu', (e) => e.preventDefault());
    on(this.chatIn, 'keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        const text = this.chatIn.value.trim();
        if (text) this.net.send({ t: 'chat', ch: this.chatCh, text });
        this.chatIn.value = ''; this.chatIn.blur(); $('#chatbox').classList.remove('open');
      } else if (e.key === 'Escape') { this.chatIn.blur(); $('#chatbox').classList.remove('open'); }
      else if (e.key === 'Tab') { e.preventDefault(); this.chatCh = this.chatCh === 'room' ? 'team' : this.chatCh === 'team' ? 'global' : 'room'; $('#chatch').textContent = tr(CHANNELS[this.chatCh]); }
    });
    on($('#menubtn'), 'click', () => this.gameMenu());
    on($('#helpbtn'), 'click', () => this.helpOverlay());
    on($('#techbtn'), 'click', () => this.techTree());
  }

  gameMenu() {
    const box = el('div', { class: 'panel menu-box' },
      el('h2', { text: tr('Game Menu') }),
      el('button', { class: 'btn', text: tr('Resume'), onclick: () => this.closeOverlay() }),
      this.canSave() ? el('button', { class: 'btn', text: tr('Save Game'), onclick: () => this.saveDialog() }) : null,
      this.spectator ? null : el('button', { class: 'btn', text: tr('Tech Tree (F2)'), onclick: () => this.techTree() }),
      el('button', { class: 'btn', text: tr('Keyboard Shortcuts (?)'), onclick: () => this.helpOverlay() }),
      el('button', { class: 'btn', text: tr('Manual & FAQ (F4)'), onclick: () => this.manual() }),
      el('button', { class: 'btn', text: tr('Settings'), onclick: () => this.app.showSettings() }),
      this.spectator ? null : el('button', { class: 'btn danger', text: tr('Resign'), onclick: () => this.ask(() => [tr('Resign?'), tr('You will lose this game.'), tr('Resign'), () => this.send({ c: 'resign' }), { danger: true }]) }),
      el('button', { class: 'btn', text: tr('Leave to Menu'), onclick: () => this.app.leaveGame() }));
    this.openOverlay(box, 'menu');
  }

  canSave() { return !this.spectator && this.app.me && !this.app.me.guest; }

  openOverlay(box, kind) {
    this.hideTip();
    this.modal = kind;
    this.keys.clear();
    $('#overlay').replaceChildren(box);
    $('#overlay').classList.remove('hidden');
  }

  closeOverlay() {
    if (this.over) return;
    this.modal = null;
    $('#overlay').classList.add('hidden');
    $('#overlay').replaceChildren();
  }

  overlayOpen() { return !$('#overlay').classList.contains('hidden'); }

  // ask shows a small in-game confirmation (Enter = OK, Esc = cancel). make
  // returns its texts, so that it can be shown again in another language.
  ask(make, typed) {
    this.asked = make;
    const [title, text, okLabel, onOk, opts] = make();
    let input = null;
    const ok = () => { const v = input ? input.value.trim() : null; this.closeOverlay(); onOk(v); };
    if (opts.input !== undefined) {
      input = el('input', { type: 'text', maxlength: '64', value: typed ?? opts.input });
      input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') ok(); else if (e.key === 'Escape') this.closeOverlay(); });
    }
    const box = el('div', { class: 'panel menu-box dialog' },
      el('h2', { text: title }), text ? el('p', { text }) : null, input,
      el('div', { class: 'row' },
        el('button', { class: 'btn' + (opts.danger ? ' danger' : ' primary'), text: okLabel, onclick: ok }),
        el('button', { class: 'btn', text: tr('Cancel'), onclick: () => this.closeOverlay() })));
    this.openOverlay(box, 'dialog');
    this.modalOk = ok;
    if (input) { input.focus(); input.select(); }
  }

  saveDialog(quick) {
    if (!this.canSave()) { this.toast(tr('Log in with an account to save games')); return; }
    const time = fmtTime(this.snap ? this.snap.time : 0);
    // the quick save's own name is kept in English and translated when shown
    if (quick) { this.net.send({ t: 'save', name: `Quick save: ${this.level.name} — ${time}` }); this.toast(tr('Quick save…')); return; }
    this.ask(() => [tr('Save game'), tr('Name this saved game:'), tr('Save'), (v) => { if (v) this.net.send({ t: 'save', name: v }); }, { input: `${say(this.level.name)} — ${time}` }]);
  }

  // ------------------------------------------------------------ tech tree
  // techTree shows the player's own tree: one column per age, rows for the
  // age advance, buildings, every unit line and every technology line. Each
  // cell is coloured by status; clicking an available technology queues it
  // at the least busy academy. refresh re-renders in place (scroll kept).
  techTree(refresh) {
    if (this.spectator || this.over) return;
    if (!refresh && this.modal === 'tech') { this.closeOverlay(); return; }
    this.techT = performance.now();
    const D = this.defs, me = this.you, maxAge = this.map.maxAge, age = this.age;
    const theme = this.map.theme, mt = this.map.mapType;
    const own = [...this.ents.values()].filter(e => e.o === me && e.k === 1);
    const queued = new Map(); // tech id or 'age' -> progress 0..1
    for (const b of own) (b.q || []).forEach((q, i) => { const k = q.a ? 'age' : q.t; if (k) queued.set(k, i === 0 ? q.p || 0 : 0); });
    const academies = own.filter(b => b.t === 'academy' && !(b.p > 0));
    const ages = D.ages.slice(0, maxAge + 1);
    const eraOf = (a) => D.ages[a].era;

    // status: done | now (available) | busy (queued) | later (future age in this level) | off (not on this map)
    const cell = (status, icon, title, lines, onclick, prog) => {
      const c = el('div', { class: 'tt-cell ' + status }, icon);
      if (status === 'done') c.append(el('span', { class: 'tt-badge', text: '✓' }));
      if (status === 'busy') c.append(el('div', { class: 'tt-prog' }, el('div', { style: `width:${Math.round((prog || 0) * 100)}%` })));
      c.addEventListener('mouseenter', () => this.showTip(title, lines, c));
      c.addEventListener('mouseleave', () => this.hideTip());
      if (onclick) { c.classList.add('click'); c.addEventListener('click', (ev) => { ev.stopPropagation(); onclick(); }); }
      return c;
    };
    const rows = [];
    // every age column is a fixed-width .tt-col so rows line up with the header
    const row = (label, cells, sub) => rows.push(el('div', { class: 'tt-row' + (sub ? ' sub' : '') }, el('div', { class: 'tt-label', text: label }), ...cells.map(c => el('div', { class: 'tt-col' }, c))));

    // age advance
    row(tr('Age'), ages.map((a, i) => {
      const st = i <= age ? 'done' : queued.has('age') && i === age + 1 ? 'busy' : i === age + 1 ? 'now' : 'later';
      const lines = [tr(a.years), tr(a.desc), i > 0 ? tr('Advance: {cost}', { cost: this.costText(a.advanceCost) }) : tr('Starting age'),
        st === 'now' ? tr('Advance at your town centre') : st === 'busy' ? tr('Advancing…') : ''];
      return cell(st, techIcon('age', i + 1, 40), `${romanNum(i + 1)}. ${tr(a.name)}`, lines, null, queued.get('age'));
    }));
    // buildings unlocked per age
    row(tr('Buildings'), ages.map((a, i) => {
      const ids = Object.keys(D.buildings).filter(id => D.buildings[id].age === i && !(id === 'dock' && !this.map.naval));
      const box = el('div', { class: 'tt-stack' });
      for (const id of ids) {
        const d = D.buildings[id], era = eraOf(Math.max(i, Math.min(age, maxAge)));
        const name = tr(D.buildingNames[id]?.[era] || d.name);
        box.append(cell(i <= age ? 'done' : 'later', iconCanvas('building', id, d, era, me, theme, 32), name,
          [tr(d.desc), tr('Cost: {cost}', { cost: this.costText(this.buildCost(id)) }), i <= age ? tr('Available') : tr('Requires {age}', { age: tr(D.ages[i].name) })]));
      }
      return box;
    }), true);
    // unit lines
    const LINES = [['worker', N_('Workers')], ['infantry', N_('Infantry')], ['ranged', N_('Ranged')], ['mounted', N_('Mounted')], ['siege', N_('Siege')], ['naval', N_('Warships')], ['fisher', N_('Fishing boats')]];
    for (const [cls, label] of LINES) {
      const line = D.unitLine[cls];
      if (!line || ((cls === 'naval' || cls === 'fisher') && !this.map.naval)) continue;
      const current = bestUnit(D, cls, age);
      row(tr(label), ages.map((a, i) => {
        const id = line[i];
        if (!id) return el('div', { class: 'tt-cell empty' });
        const u = D.units[id];
        const st = id === current ? 'now' : i <= age ? 'done old' : 'later';
        return cell(st, iconCanvas('unit', id, u, u.era, me, theme, 40), tr(u.name),
          [tr(u.desc), tr('Cost: {cost}', { cost: this.costText(u.cost) }), tr('HP {hp} · Attack {attack} · Range {range}', u),
            st === 'now' ? tr('Your current unit — train it now') : i <= age ? tr('Upgraded to a newer unit') : tr('Requires {age}', { age: tr(D.ages[i].name) })]);
      }));
    }
    // technology lines (one row per kind)
    const KINDS = [['attack', N_('Attack')], ['armor', N_('Armour')], ['hp', N_('Hit points')], ['gather', N_('Gathering')], ['mining', N_('Mining')], ['farm', N_('Farming')], ['fish', N_('Fishing tech')], ['naval', N_('Naval tech')]];
    const techs = Object.values(D.techs);
    for (const [kind, label] of KINDS) {
      const list = techs.filter(t => t.kind === kind);
      if (!list.length) continue;
      if (list.every(t => t.mapTypes && !t.mapTypes.includes(mt))) continue;
      row(tr(label), ages.map((a, i) => {
        const here = list.filter(t => t.age === i).sort((x, y) => x.id.localeCompare(y.id));
        if (!here.length) return el('div', { class: 'tt-cell empty' });
        const box = el('div', { class: here.length > 1 ? 'tt-stack' : 'tt-one' });
        for (const t of here) {
          const offMap = t.mapTypes && !t.mapTypes.includes(mt);
          const st = this.techs.has(t.id) ? 'done' : offMap ? 'off' : queued.has(t.id) ? 'busy' : t.age <= age ? 'now' : 'later';
          const can = st === 'now' && academies.length > 0;
          const hint = st === 'done' ? tr('Researched') : st === 'busy' ? tr('Researching…') : offMap ? tr('Not available on this map type')
            : st === 'later' ? tr('Requires {age}', { age: tr(D.ages[t.age].name) }) : academies.length ? (this.canAfford(t.cost) ? tr('Click to research') : tr('Click to research (not enough resources yet)')) : tr('Researched at the {building} — build one first', { building: tr(D.buildingNames.academy?.[eraOf(age)] || D.buildings.academy.name) });
          box.append(cell(st + (can && !this.canAfford(t.cost) ? ' poor' : ''), kindIcon(t.kind, t.age, here.length > 1 ? 30 : 40), tr(t.name),
            [tr(t.desc), tr('Cost: {cost}', { cost: this.costText(t.cost) }), hint],
            can ? () => {
              const b = academies.slice().sort((x, y) => (x.q ? x.q.length : 0) - (y.q ? y.q.length : 0))[0];
              this.send({ c: 'research', t: b.i, w: t.id }); sfx('click'); this.toast(tr('Researching {tech}', { tech: tr(t.name) }));
              setTimeout(() => { if (this.modal === 'tech') this.techTree(true); }, 300);
            } : null, queued.get(t.id)));
        }
        return here.length > 1 ? box : box.firstChild;
      }));
    }
    const done = techs.filter(t => this.techs.has(t.id)).length;
    const avail = techs.filter(t => !t.mapTypes || t.mapTypes.includes(mt)).filter(t => t.age <= maxAge).length;
    const head = el('div', { class: 'tt-row tt-head' }, el('div', { class: 'tt-label' }),
      ...ages.map((a, i) => el('div', { class: 'tt-age' + (i === age ? ' cur' : i < age ? ' past' : ''), title: tr(a.years) },
        el('b', { text: romanNum(i + 1) }), el('span', { text: tr(a.name).replace(/ Age$/, '') }))));
    const legend = el('div', { class: 'tt-legend' }, ...[['done', N_('Done')], ['now', N_('Available now')], ['busy', N_('In progress')], ['later', N_('Later age')], ['off', N_('Not on this map')]]
      .map(([c, t]) => el('span', {}, el('i', { class: 'tt-cell ' + c }), tr(t))));
    const old = $('#overlay .tt-grid');
    const scroll = old ? [old.scrollLeft, old.scrollTop] : null;
    const grid = el('div', { class: 'tt-grid' }, head, ...rows);
    const box = el('div', { class: 'panel tech-box' },
      el('div', { class: 'help-head' },
        el('h2', { text: tr('Your Tech Tree') }),
        el('div', { class: 'tt-sum', text: `${tr(D.ages[age].name)} · ${tr('{n} of {all} technologies researched', { n: done, all: avail })}${academies.length ? '' : ' · ' + tr('no academy yet')}` }),
        el('button', { class: 'btn small', text: tr('Close (Esc)'), onclick: () => this.closeOverlay() })),
      legend, grid);
    if (refresh && this.modal === 'tech') { $('#overlay').replaceChildren(box); } else this.openOverlay(box, 'tech');
    if (scroll) { grid.scrollLeft = scroll[0]; grid.scrollTop = scroll[1]; }
    else { // start with the current age in view
      const cur = grid.querySelector('.tt-age.cur');
      if (cur) grid.scrollLeft = Math.max(0, cur.offsetLeft - 260);
    }
  }

  // manual opens the user manual / FAQ window (F4); Esc or F4 closes it.
  manual(tab = 'manual') {
    if (this.over) return;
    if (this.modal === 'manual') { this.closeOverlay(); return; }
    this.openOverlay(manualBox(tab, () => this.closeOverlay()), 'manual');
  }

  helpOverlay() {
    if (this.over) return;
    if (this.modal === 'help') { this.closeOverlay(); return; }
    const cols = SHORTCUTS.map(([group, rows]) => el('section', {},
      el('h3', { text: tr(group) }),
      el('table', {}, ...rows.map(([k, d]) => el('tr', {}, el('td', {}, ...tr(k).split('  ').map(p => el('kbd', { text: p }))), el('td', { text: tr(d) }))))));
    const box = el('div', { class: 'panel help-box' },
      el('div', { class: 'help-head' }, el('h2', { text: tr('Keyboard Shortcuts') }), el('button', { class: 'btn small', text: tr('Close (Esc)'), onclick: () => this.closeOverlay() })),
      el('div', { class: 'help-grid' }, ...cols),
      el('p', { class: 'keys', text: tr('Tip: every command button shows its hotkey in the corner; hover a button for details.') }),
      el('div', { class: 'row' },
        el('button', { class: 'btn small', text: tr('User Manual (F4)'), onclick: () => this.manual('manual') }),
        el('button', { class: 'btn small', text: tr('FAQ'), onclick: () => this.manual('faq') })));
    this.openOverlay(box, 'help');
  }

  pick(sx, sy) {
    const [wx, wy] = this.r.toWorld(sx, sy);
    let best = null, bd = 1e9;
    for (const e of this.ents.values()) {
      let d;
      if (e.k === 1) {
        const s = e.def.size / 2;
        if (Math.abs(wx - e.x) <= s && Math.abs(wy - e.y) <= s) d = 0.5;
        else {
          // allow clicking on the tall part of the sprite
          const [ex, ey] = this.r.toScreen(e.x, e.y, 0.8);
          const r = 18 * e.def.size * this.r.zoom;
          if (Math.hypot(sx - ex, sy - ey) < r) d = 0.8; else continue;
        }
      } else {
        const z = e.def && e.def.flying ? 1.3 : e.k === 2 && e.t === 'tree' ? 0.9 : 0.4;
        const [ex, ey] = this.r.toScreen(e.x, e.y, z);
        d = Math.hypot(sx - ex, sy - ey) / (this.r.zoom * 16);
        if (d > 1.2) continue;
        if (e.k === 0) d -= 0.4; // prefer units
      }
      if (d < bd) { bd = d; best = e; }
    }
    return best;
  }

  mouseDown(e) {
    const x = e.offsetX, y = e.offsetY;
    if (e.button === 0) {
      if (this.placing) { this.placeAt(x, y, e.shiftKey); return; }
      if (this.amoveMode) {
        const [wx, wy] = this.r.toWorld(x, y);
        const ids = this.selected().filter(u => u.o === this.you && u.k === 0).map(u => u.i);
        if (ids.length) { this.send({ c: 'amove', ids, x: wx, y: wy }); sfx('ack'); this.marker = { x: wx, y: wy, t: this.r.time, c: '#ff7a5a' }; }
        this.amoveMode = false;
        return;
      }
      this.drag = { x0: x, y0: y, x1: x, y1: y, shift: e.shiftKey };
    } else if (e.button === 2) {
      if (this.placing || this.amoveMode) { this.placing = null; this.amoveMode = false; return; }
      this.rightClick(x, y, e.shiftKey);
    }
  }

  mouseMove(e) {
    const r = this.cv.getBoundingClientRect();
    this.mouse.x = e.clientX - r.left; this.mouse.y = e.clientY - r.top;
    this.mouse.in = e.target === this.cv;
    if (this.drag) { this.drag.x1 = this.mouse.x; this.drag.y1 = this.mouse.y; }
  }

  mouseUp(e) {
    if (e.button !== 0 || !this.drag) return;
    const d = this.drag; this.drag = null;
    const add = d.shift;
    if (!add) this.sel.clear();
    if (Math.abs(d.x1 - d.x0) < 5 && Math.abs(d.y1 - d.y0) < 5) {
      const t = this.pick(d.x0, d.y0);
      if (t) { if (add && this.sel.has(t.i)) this.sel.delete(t.i); else this.sel.add(t.i); this.selectSound(t); }
    } else {
      const x0 = Math.min(d.x0, d.x1), x1 = Math.max(d.x0, d.x1), y0 = Math.min(d.y0, d.y1), y1 = Math.max(d.y0, d.y1);
      let any = null;
      for (const en of this.ents.values()) {
        if (en.k !== 0 || en.o !== this.you) continue;
        const [sx, sy] = this.r.toScreen(en.x, en.y, 0.3);
        if (sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1) { this.sel.add(en.i); any = en; }
      }
      if (any) this.selectSound(any);
    }
    this.menuPage = 'main';
    this.hudDirty = true;
  }

  selectSound(e) {
    if (e.o !== this.you) return;
    sfx(e.k === 0 && e.def.class !== 'worker' ? 'selectMil' : 'select');
  }

  dblClick(e) {
    const t = this.pick(e.offsetX, e.offsetY);
    if (!t || t.o !== this.you || t.k !== 0) return;
    for (const en of this.ents.values()) {
      if (en.o !== this.you || en.t !== t.t) continue;
      const [sx, sy] = this.r.toScreen(en.x, en.y);
      if (sx >= 0 && sy >= 0 && sx <= this.r.W && sy <= this.r.H) this.sel.add(en.i);
    }
    this.hudDirty = true;
  }

  rightClick(x, y, shift) {
    const own = this.selected().filter(e => e.o === this.you);
    const [wx, wy] = this.r.toWorld(x, y);
    const blds = own.filter(e => e.k === 1);
    const units = own.filter(e => e.k === 0);
    if (!units.length && blds.length) {
      for (const b of blds) this.send({ c: 'rally', t: b.i, x: wx, y: wy });
      this.marker = { x: wx, y: wy, t: this.r.time };
      sfx('ack');
      return;
    }
    if (!units.length) return;
    const t = this.pick(x, y);
    const ids = units.map(u => u.i);
    if (t) {
      this.send({ c: 'smart', ids, t: t.i, x: wx, y: wy });
      this.marker = { x: t.x, y: t.y, t: this.r.time, c: t.o >= 0 && t.o !== this.you && !this.allied(t.o) ? '#ff5a4a' : '#ffe27a' };
    } else {
      this.send({ c: 'move', ids, x: wx, y: wy });
      this.marker = { x: wx, y: wy, t: this.r.time };
    }
    sfx('ack');
  }

  allied(o) { const a = this.players[o], b = this.players[this.you]; return a && b && a.t === b.t; }

  placeAt(x, y, keep) {
    const [wx, wy] = this.r.toWorld(x, y);
    const p = this.placing;
    const tx = Math.floor(wx - p.size / 2 + 0.5), ty = Math.floor(wy - p.size / 2 + 0.5);
    const ids = this.selected().filter(e => e.o === this.you && e.k === 0 && e.def.class === 'worker').map(e => e.i);
    if (!this.placementOK(tx, ty, p.size, p.type)) { sfx('error'); this.toast(tr('Cannot build there')); return; }
    this.send({ c: 'build', ids, x: tx, y: ty, w: p.type });
    if (!keep) this.placing = null;
  }

  miniClick(e) {
    e.preventDefault();
    const S = this.mini.width;
    const rect = this.mini.getBoundingClientRect();
    const px = (e.clientX - rect.left) * S / rect.width, py = (e.clientY - rect.top) * S / rect.height;
    const [wx, wy] = this.r.miniToWorld(px, py, S);
    if (e.button === 2) {
      const ids = this.selected().filter(u => u.o === this.you && u.k === 0).map(u => u.i);
      if (ids.length) { this.send({ c: 'move', ids, x: wx, y: wy }); sfx('ack'); }
    } else {
      this.r.centerOn(wx, wy);
      const move = (ev) => { const qx = (ev.clientX - rect.left) * S / rect.width, qy = (ev.clientY - rect.top) * S / rect.height; this.r.centerOn(...this.r.miniToWorld(qx, qy, S)); };
      const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
      window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
    }
  }

  keyDown(e) {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;
    if (!$('#screens').classList.contains('hidden')) return; // settings shown over the game
    const k = e.key.toLowerCase();
    const ctrl = e.ctrlKey || e.metaKey;
    if (k === '?' || k === 'f1' || (k === '/' && e.shiftKey)) { e.preventDefault(); this.helpOverlay(); return; }
    if (k === 'f2' || (k === 'y' && !e.shiftKey && !ctrl)) { e.preventDefault(); this.techTree(); return; }
    if (k === 'f4') { e.preventDefault(); this.manual(); return; }
    // while a window is open only its own keys work
    if (this.overlayOpen()) {
      if (k === 'escape' || (k === 'f10' && this.modal === 'menu') || (k === 'f4' && this.modal === 'manual')) { e.preventDefault(); this.closeOverlay(); }
      else if (k === 'enter' && this.modal === 'dialog' && this.modalOk) { e.preventDefault(); this.modalOk(); }
      return;
    }
    this.keys.add(k);
    if (k === 'enter') { $('#chatbox').classList.add('open'); this.chatIn.focus(); e.preventDefault(); return; }
    if (k === 'escape') {
      if (this.placing || this.amoveMode) { this.placing = null; this.amoveMode = false; return; }
      if (this.menuPage !== 'main') { this.menuPage = 'main'; this.menuDirty = true; return; }
      this.sel.clear(); this.hudDirty = true; return;
    }
    if (k === 'f10') { e.preventDefault(); this.gameMenu(); return; }
    if (ctrl && k === 's') { e.preventDefault(); this.saveDialog(true); return; }
    if (ctrl && k === 'a') { e.preventDefault(); this.selectWhere(x => x.k === 0); return; }
    if (e.shiftKey && k === 'm') { const a = audioSettings(); a.muted = !a.muted; saveAudio(); this.toast(a.muted ? tr('Sound muted') : tr('Sound on')); return; }
    if (k === '+' || k === '=') { this.r.setZoom(this.r.zoom * 1.15); return; }
    if (k === '-' || k === '_') { this.r.setZoom(this.r.zoom / 1.15); return; }
    if (k === '0' && !ctrl) { this.r.setZoom(1); return; }
    if (k === ' ') {
      e.preventDefault();
      const a = this.alertAt;
      if (a) this.r.centerOn(a.x, a.y); else this.toast(tr('No recent alerts'));
      return;
    }
    if (k === 'backspace') {
      e.preventDefault();
      const s = this.selected();
      if (s.length) this.r.centerOn(s.reduce((t, x) => t + x.x, 0) / s.length, s.reduce((t, x) => t + x.y, 0) / s.length);
      return;
    }
    if (this.spectator) return;
    if (e.shiftKey && BUILD_KEYS[k] && this.selected().some(x => x.o === this.you && x.k === 0 && x.def.class === 'worker')) {
      const id = BUILD_KEYS[k], d = this.defs.buildings[id];
      if (!d || d.age > this.map.maxAge || (id === 'dock' && !this.map.naval)) { sfx('error'); return; }
      if (d.age > this.age) { sfx('error'); this.toast(tr('Requires {age}', { age: tr(this.defs.ages[d.age].name) })); return; }
      e.preventDefault(); this.startPlacing(id); return;
    }
    if (/^[1-9]$/.test(k) || (e.shiftKey && /^Digit[1-9]$/.test(e.code))) {
      const n = e.code && e.code.startsWith('Digit') ? e.code.slice(5) : k;
      if (ctrl) { e.preventDefault(); this.groups[n] = [...this.sel]; this.toast(tr('Group {n} set', { n })); return; }
      if (e.shiftKey) { this.groups[n] = [...new Set([...(this.groups[n] || []), ...this.sel])]; this.toast(tr('Added to group {n}', { n })); return; }
    }
    if (/^[1-9]$/.test(k)) {
      const g = (this.groups[k] || []).filter(id => this.ents.has(id));
      if (g.length) {
        const now = performance.now();
        if (this.lastGroup === k && now - this.lastGroupT < 400) { const e0 = this.ents.get(g[0]); this.r.centerOn(e0.x, e0.y); }
        this.lastGroup = k; this.lastGroupT = now;
        this.sel = new Set(g); this.hudDirty = true;
      }
      return;
    }
    if (k === 'h') {
      const tcs = [...this.ents.values()].filter(x => x.o === this.you && x.t === 'town_center');
      if (tcs.length) { this.tcIdx = e.shiftKey ? ((this.tcIdx || 0) + 1) % tcs.length : 0; const tc = tcs[this.tcIdx]; this.sel = new Set([tc.i]); this.r.centerOn(tc.x, tc.y); this.hudDirty = true; this.menuPage = 'main'; }
      return;
    }
    if (k === '.' || k === ',') {
      const worker = k === '.';
      const idle = [...this.ents.values()].filter(x => x.o === this.you && x.k === 0 && x.s === 0 && (x.def.class === 'worker') === worker);
      if (!idle.length) { this.toast(worker ? tr('No idle workers') : tr('No idle military units')); return; }
      if (ctrl) { e.preventDefault(); this.sel = new Set(idle.map(x => x.i)); }
      else { this.idleIdx = ((this.idleIdx || 0) + 1) % idle.length; const w = idle[this.idleIdx]; this.sel = new Set([w.i]); this.r.centerOn(w.x, w.y); }
      this.menuPage = 'main'; this.hudDirty = true;
      return;
    }
    if (k === 'm' && !ctrl) { this.selectWhere(x => x.k === 0 && x.def.class !== 'worker'); return; }
    if (ctrl) return; // leave browser shortcuts alone
    // command hotkeys (Shift is passed on: Shift+train key trains 5)
    for (const b of this.cmdEl.querySelectorAll('button.cmd')) {
      if (b.dataset.key && b.dataset.key === k) { b.dispatchEvent(new MouseEvent('click', { shiftKey: e.shiftKey, bubbles: true })); e.preventDefault(); return; }
    }
  }

  selectWhere(f) {
    const ids = [...this.ents.values()].filter(x => x.o === this.you && f(x)).map(x => x.i);
    if (!ids.length) { this.toast(tr('Nothing to select')); return; }
    this.sel = new Set(ids); this.menuPage = 'main'; this.hudDirty = true;
  }

  // --------------------------------------------------------- frame
  // In demo mode the camera drifts to where the action is.
  autoCamera(ts) {
    if (ts > this.nextPan) {
      this.nextPan = ts + 9000;
      const busy = [...this.ents.values()].filter(e => e.k === 0 && e.o >= 0 && (e.b || e.s === 3 || e.s === 2));
      const pool = busy.length ? busy : [...this.ents.values()].filter(e => e.k === 1);
      if (pool.length) { const e = pool[Math.floor(Math.random() * pool.length)]; this.camTarget = [e.x, e.y]; }
    }
    if (this.camTarget) {
      const [tx, ty] = iso(this.camTarget[0], this.camTarget[1]);
      this.r.camX += (tx - this.r.camX) * 0.02; this.r.camY += (ty - this.r.camY) * 0.02;
    }
  }

  frame(ts) {
    this.raf = requestAnimationFrame((t) => this.frame(t));
    const dt = Math.min(0.1, (ts - this.lastFrame) / 1000);
    this.lastFrame = ts;
    this.tipWatchdog();
    // camera scrolling
    const sp = 900 * dt;
    let dx = 0, dy = 0;
    if (this.keys.has('arrowleft')) dx -= sp;
    if (this.keys.has('arrowright')) dx += sp;
    if (this.keys.has('arrowup')) dy -= sp;
    if (this.keys.has('arrowdown')) dy += sp;
    if (this.mouse.in && !this.drag) {
      if (this.mouse.x < 8) dx -= sp; if (this.mouse.x > this.r.W - 8) dx += sp;
      if (this.mouse.y < 8) dy -= sp; if (this.mouse.y > this.r.H - 8) dy += sp;
    }
    if (dx || dy) this.r.pan(dx, dy);
    if (this.spectator) this.autoCamera(ts);
    // interpolate
    const a = clamp((performance.now() - this.snapT) / 100, 0, 1);
    const list = [];
    for (const e of this.ents.values()) {
      e.rx = lerp(e.px, e.x, a); e.ry = lerp(e.py, e.y, a);
      e.moving = e.k === 0 && Math.hypot(e.x - e.px, e.y - e.py) > 0.005;
      list.push({ ...e, x: e.rx, y: e.ry, prog: e.p || 0, hp: e.h, v: e.vrt });
    }
    let ghost = null;
    if (this.placing && this.mouse.in) {
      const [wx, wy] = this.r.toWorld(this.mouse.x, this.mouse.y);
      const p = this.placing;
      const tx = Math.floor(wx - p.size / 2 + 0.5), ty = Math.floor(wy - p.size / 2 + 0.5);
      ghost = { type: p.type, size: p.size, x: tx, y: ty, ok: this.placementOK(tx, ty, p.size, p.type), era: this.defs.ages[this.age].era };
    }
    let rally = null;
    if (this.sel.size === 1) { const b = this.ents.get([...this.sel][0]); if (b && b.rl) rally = b.rl; }
    const F = { ents: list, fog: this.fog, fogDirty: this.fogDirty, sel: this.sel, you: this.you, ghost, rally, marker: this.marker,
      box: this.drag && (Math.abs(this.drag.x1 - this.drag.x0) > 4 || Math.abs(this.drag.y1 - this.drag.y0) > 4) ? this.drag : null };
    this.r.draw(F, dt);
    this.fogDirty = F.fogDirty;
    this.miniT = (this.miniT || 0) + dt;
    if (this.miniT > 0.25) { this.miniT = 0; this.alerts = this.alerts.filter(a => performance.now() / 1000 - a.t < 6); this.r.minimap(this.mini, list, this.fog, this.you, this.alerts); }
    if (this.hudDirty) { this.hudDirty = false; this.updateHUD(); }
    this.cv.style.cursor = this.placing ? 'copy' : this.amoveMode ? 'crosshair' : 'default';
  }
}

export function bestUnit(defs, cls, age) {
  const line = defs.unitLine[cls] || [];
  for (let a = Math.min(age, line.length - 1); a >= 0; a--) if (line[a]) return line[a];
  return '';
}

export function objectiveText(o, defs, maxAge) {
  if (!o) return '';
  switch (o.type) {
    case 'survive': return tr('Survive for {n} minutes', { n: o.minutes });
    case 'advance': return tr('Be the first to reach the {age}', { age: tr(defs.ages[maxAge].name) });
    default: return tr('Destroy all enemies');
  }
}
