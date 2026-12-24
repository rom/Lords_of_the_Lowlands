// Application shell: authentication, menus, lobby, rooms and chat.
import { openManual } from './manual.js';
import { el, $, $$, api, TEAM, TEAM_NAMES, DIFFICULTIES, MAP_TYPES, THEMES } from './util.js';
import { makeSigner, integrityReport } from './integrity.js';
import { Net } from './net.js';
import { GameClient, objectiveText } from './game.js';
import { Renderer } from './render.js';
import { initAudio, sfx, playMusic, stopMusic, audioSettings, saveAudio } from './audio.js';
import { romanNum } from './sprites.js';
import { t as tr, N_, locale, liveText, onLang, pickLang, setLang } from './i18n.js';
import { mountFlags, showFlags } from './flags.js';
import { say } from './messages.js';

class App {
  constructor() {
    this.me = null;
    this.defs = null;
    this.levels = null;
    this.game = null;
    this.room = null;
    this.net = new Net((m) => this.onMsg(m), (s) => this.onNetState(s));
    this.sign = null;
    this.lastInput = Date.now();
    setLang(pickLang(audioSettings().lang)); // before anything fills the page
    this.mode = 'signin';
    this.bindUI();
    this.bindLang();
    this.boot();
  }

  async boot() {
    try { this.defs = await api('/api/defs'); } catch (e) { liveText($('#autherr'), () => tr('Server unavailable')); }
    try { this.pub = await api('/api/config'); } catch (e) { this.pub = { registration: 'open', allowGuests: true, demo: { enabled: false } }; }
    this.applyPolicy();
    this.fillSelects();
    if (this.defs) this.backdrop();
    try { this.me = await api('/api/me'); } catch (e) { this.me = null; }
    if (this.me) this.loggedIn(); else this.show('login');
  }

  fillSelects() {
    for (const sel of $$('.diffsel')) {
      sel.replaceChildren(...(sel.dataset.default ? [el('option', { value: '', text: tr(sel.dataset.default) })] : []),
        ...DIFFICULTIES.map(([v, t]) => el('option', { value: v, text: tr(t), selected: v === 'normal' && !sel.dataset.default ? '' : null })));
    }
    // map size presets (mini ... enormous) come from the server's defs
    for (const sel of $$('.sizesel')) {
      sel.replaceChildren(...(sel.dataset.default ? [el('option', { value: '', text: tr(sel.dataset.default) })] : []),
        ...((this.defs && this.defs.mapSizes) || []).map(z => el('option', { value: z.id, text: `${tr(z.name)} (${z.tiles}×${z.tiles})`, selected: z.id === 'normal' && !sel.dataset.default ? '' : null })));
    }
    $('#skmaptype').replaceChildren(...MAP_TYPES.map(([v, t]) => el('option', { value: v, text: tr(t) })));
  }

  // The language flags show on every screen and window, but not over a battle.
  bindLang() {
    mountFlags((code) => { audioSettings().lang = code; saveAudio(); });
    const flags = () => showFlags(!$('#screens').classList.contains('hidden') || !$('#overlay').classList.contains('hidden'));
    const seen = new MutationObserver(flags);
    for (const id of ['#screens', '#overlay']) seen.observe($(id), { attributeFilter: ['class'] });
    onLang(() => this.relang());
  }

  // relang redraws what the script has written, after a change of language.
  relang() {
    if (!this.pub) return; // still starting
    const keep = [...$$('#campaign select, #skirmish select, #lobby select')].map(s => [s, s.value]);
    const restore = () => { for (const [s, v] of keep) s.value = v; };
    this.applyPolicy();
    this.authLabel();
    this.fillSelects();
    restore();
    if (this.lobby) this.renderLobby(this.lobby);
    if (this.room) this.renderRoom(this.room);
    if (this.me && !this.game) this.whoText();
    if (this.me && this.defs && (!this.game || this.screen === 'settings')) Promise.resolve(this.fill(this.screen)).then(restore, restore);
    if (this.game) this.game.relang();
  }

  authLabel() {
    $('#authbtn').textContent = { signin: tr('Sign in'), register: tr('Create account'), guest: tr('Play as guest') }[this.mode];
  }

  // Adapt the login form to the server's account policy.
  applyPolicy() {
    const p = this.pub;
    const reg = $('.tab[data-tab=register]'), guest = $('.tab[data-tab=guest]');
    reg.classList.toggle('hidden', p.registration === 'closed');
    reg.textContent = p.registration === 'approval' ? tr('Request account') : tr('Register');
    guest.classList.toggle('hidden', !p.allowGuests);
    $('#authpw').minLength = p.minPasswordLength || 8;
  }

  show(id) {
    for (const s of $$('.screen')) s.classList.toggle('hidden', s.id !== id);
    $('#logo').classList.toggle('small', id !== 'login' && id !== 'menu');
    this.screen = id;
    this.fill(id);
  }

  fill(id) {
    if (id === 'campaign') return this.loadCampaign();
    if (id === 'halloffame') return this.loadScores();
    if (id === 'lobby') return this.loadLevelsInto($('#newlevel'));
    if (id === 'skirmish') return this.loadSkirmish();
    if (id === 'settings') return this.loadSettings();
    if (id === 'loadgame') return this.loadSaves();
  }

  bindUI() {
    for (const t of $$('.tab')) t.addEventListener('click', () => {
      const mode = this.mode = t.dataset.tab;
      $$('.tab').forEach(x => x.classList.toggle('active', x === t));
      $('#pwrow').classList.toggle('hidden', mode === 'guest');
      this.authLabel();
      $('#authpw').autocomplete = mode === 'register' ? 'new-password' : 'current-password';
    });
    $('#authform').addEventListener('submit', async (e) => {
      e.preventDefault(); initAudio(); sfx('click');
      const mode = this.mode, name = $('#authname').value.trim(), password = $('#authpw').value;
      liveText($('#authmsg'), null);
      try {
        const path = mode === 'guest' ? '/api/guest' : mode === 'register' ? '/api/register' : '/api/login';
        const body = mode === 'guest' ? { name } : { name, password };
        const code = $('#authcode').value.trim();
        if (mode === 'signin' && code) body.code = code;
        const res = await api(path, { method: 'POST', body });
        liveText($('#autherr'), null);
        if (res.pending) { liveText($('#authmsg'), () => say(res.message)); return; }
        this.me = res;
        $('#mfarow').classList.add('hidden'); $('#authcode').value = '';
        if (res.mfaSetup) { this.mfaSetup(); return; }
        this.loggedIn();
      } catch (err) {
        if (err.data && err.data.mfa) { $('#mfarow').classList.remove('hidden'); $('#authcode').focus(); }
        liveText($('#autherr'), () => say(err.message)); sfx('error');
      }
    });
    document.addEventListener('click', (e) => {
      const go = e.target.closest('[data-go]');
      if (go) { initAudio(); sfx('click'); this.show(go.dataset.go); }
    });
    $('#logout').addEventListener('click', async () => { await api('/api/logout', { method: 'POST', body: {} }).catch(() => {}); this.net.close(); this.me = null; this.show('login'); });
    $('#skgo').addEventListener('click', () => this.startSkirmish());
    $('#manualbtn').addEventListener('click', () => openManual('manual'));
    $('#loginmanual').addEventListener('click', () => openManual('manual'));
    $('#create').addEventListener('click', () => {
      const v = $('#newlevel').value;
      const msg = { t: 'create', name: $('#newname').value || `${this.me.name}'s battle` };
      if (v === 'skirmish:random') msg.skirmish = { theme: 'temperate', size: 112, startAge: 0, maxAge: 5, seed: Math.floor(Math.random() * 1e9), water: 0.3 };
      else msg.level = v;
      if ($('#newsize').value) msg.mapSize = $('#newsize').value;
      this.net.send(msg);
    });
    $('#lobbychatform').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = $('#lobbychatin').value.trim(); if (!v) return;
      const m = v.match(/^\/w\s+(\S+)\s+(.+)$/);
      if (m) this.net.send({ t: 'chat', ch: 'whisper', to: m[1], text: m[2] }); else this.net.send({ t: 'chat', ch: 'global', text: v });
      $('#lobbychatin').value = '';
    });
    $('#roomchatform').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = $('#roomchatin').value.trim(); if (!v) return;
      this.net.send({ t: 'chat', ch: $('#roomchatch').value, text: v });
      $('#roomchatin').value = '';
    });
    $('#startbtn').addEventListener('click', () => this.net.send({ t: 'start' }));
    $('#leaveroom').addEventListener('click', () => { this.net.send({ t: 'leave' }); this.room = null; this.show('lobby'); });
    $('#scorelevel').addEventListener('change', () => this.loadScores());
    $('#settingsback').addEventListener('click', () => this.closeSettings());
    for (const id of ['vmaster', 'vsfx', 'vmusic']) $('#' + id).addEventListener('input', (e) => { audioSettings()[id.slice(1)] = e.target.value / 100; saveAudio(); });
    $('#vmute').addEventListener('change', (e) => { audioSettings().muted = e.target.checked; saveAudio(); });
    window.addEventListener('resize', () => { if (this.bg) this.bg.resize(); });
    $('#mfaform').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/mfa/enable', { method: 'POST', body: { code: $('#mfacode').value.trim() } });
        liveText($('#mfaerr'), null);
        if (this.connected) this.show('settings'); else this.loggedIn();
      } catch (err) { liveText($('#mfaerr'), () => say(err.message)); sfx('error'); }
    });
    $('#mfacancel').addEventListener('click', () => $('#logout').click());
    $('#mfaon').addEventListener('click', () => this.mfaSetup());
    $('#mfaoff').addEventListener('click', async () => {
      try { await api('/api/mfa/disable', { method: 'POST', body: { code: $('#mfaoffcode').value.trim() } }); this.loadSettings(); }
      catch (err) { this.notify(say(err.message)); }
    });
    // demo / attract mode: any input counts as activity and ends a demo
    const activity = () => {
      this.lastInput = Date.now();
      if (this.game && this.game.spectator) this.exitDemo();
    };
    for (const ev of ['mousedown', 'keydown', 'touchstart', 'wheel']) window.addEventListener(ev, activity, { capture: true });
    window.addEventListener('mousemove', (e) => { if (Math.abs(e.movementX) + Math.abs(e.movementY) > 3) activity(); }, { capture: true });
    setInterval(() => this.idleCheck(), 5000);
  }

  idleCheck() {
    const d = this.demoCfg;
    if (!d || !d.enabled || this.game || !this.connected || this.room) return;
    if (!['menu', 'campaign', 'skirmish', 'halloffame', 'loadgame'].includes(this.screen)) return;
    if (Date.now() - this.lastInput > d.idleMinutes * 60000) {
      this.lastInput = Date.now();
      this.net.send({ t: 'demo' });
    }
  }

  exitDemo() {
    this.net.send({ t: 'leave' });
    $('#demobanner').classList.add('hidden');
    this.leaveGame(true);
  }

  async mfaSetup() {
    try {
      const r = await api('/api/mfa/setup', { method: 'POST', body: {} });
      $('#mfasecret').textContent = r.secret.replace(/(.{4})/g, '$1 ').trim();
      $('#mfauri').textContent = r.uri;
      $('#mfacode').value = '';
      this.show('mfa');
    } catch (err) { this.notify(say(err.message)); }
  }

  sendCmd(cmd) {
    if (this.sign) this.net.send(this.sign(cmd)); else this.net.send({ t: 'cmd', cmd });
  }

  async loadSaves() {
    const tbl = $('#savelist');
    if (!this.me || this.me.guest) { tbl.replaceChildren(el('tr', {}, el('td', { text: tr('Register an account to save and load games.') }))); return; }
    let saves = [];
    try { saves = await api('/api/saves'); } catch (e) { /* ignore */ }
    if (!saves.length) { tbl.replaceChildren(el('tr', {}, el('td', { text: tr('No saved games yet. Use “Save Game” in the in-game menu.') }))); return; }
    tbl.replaceChildren(el('tr', {}, ...[N_('Name'), N_('Level'), N_('Age'), N_('Time'), N_('Players'), N_('Saved'), ''].map(h => el('th', { text: tr(h) }))),
      ...saves.map(sv => el('tr', {},
        el('td', { text: say(sv.name) }), el('td', { text: say(sv.level) }), el('td', { text: tr(this.defs.ages[sv.age].name) }),
        el('td', { text: tr('{n} min', { n: Math.round(sv.minutes) }) }), el('td', { text: sv.players.join(', ') }),
        el('td', { text: new Date(sv.created).toLocaleString(locale()) }),
        el('td', {}, el('button', { class: 'btn small primary', text: tr('Resume'), onclick: () => this.net.send({ t: 'restore', save: sv.id }) }), ' ',
          el('button', { class: 'btn small danger', text: tr('Delete'), onclick: async () => { await api('/api/saves/' + sv.id, { method: 'DELETE' }).catch(() => {}); this.loadSaves(); } })))));
  }

  loggedIn() {
    this.net.connect();
    this.show('menu');
    this.renderWho();
    initAudio();
    playMusic('menu');
    const play = new URLSearchParams(location.search).get('play');
    if (play) { history.replaceState(null, '', '/'); this.net.send({ t: 'quick', level: play }); }
  }

  async renderWho() {
    try { this.me = await api('/api/me'); } catch (e) { /* ignore */ }
    this.whoText();
  }

  whoText() {
    const s = this.me.stats;
    const stats = s ? tr('Games {games} · Wins {wins} · Best {best} · Campaign {n}/17', { games: s.games, wins: s.wins, best: s.bestScore, n: s.campaign }) : '';
    $('#whoami').replaceChildren(el('div', { class: 'name', text: `⚜ ${this.me.name}` }), el('div', { class: 'fine', text: this.me.guest ? tr('Guest — register to keep your glory') : stats }));
    $('#adminlink').classList.toggle('hidden', !this.me.admin);
  }

  onNetState(s) { this.connected = s === 'open'; }

  onMsg(m) {
    switch (m.t) {
      case 'hello':
        this.sign = m.signed ? makeSigner(m.key) : null;
        this.demoCfg = m.demo;
        integrityReport().then((r) => this.net.send(r)).catch(() => {});
        break;
      case 'warn': this.notify(say(m.msg)); break;
      case 'saved': if (this.game) this.game.toast(tr('Game saved: {name}', { name: say(m.name) })); break;
      case 'lobby': this.renderLobby(m); break;
      case 'room': this.room = m; this.renderRoom(m); if (this.screen !== 'room' && !this.game) this.show('room'); break;
      case 'chat': this.chat(m); break;
      case 'start': this.startGame(m); break;
      case 'snap': if (this.game) this.game.onSnap(m.s); break;
      case 'end': if (this.game) this.game.onEnd(m); this.renderWho(); break;
      case 'error': this.notify(say(m.msg)); break;
      case 'cmderr': if (this.game) { this.game.toast(prettyErr(m.msg)); sfx('error'); } break;
    }
  }

  notify(msg) {
    if (this.game) { this.game.toast(msg); return; }
    const t = el('div', { class: 'toast', text: msg });
    $('#menutoasts')?.remove();
    const box = el('div', { id: 'menutoasts' }, t);
    document.body.append(box);
    setTimeout(() => box.remove(), 3500);
    sfx('error');
  }

  chat(m) {
    if (this.game) this.game.chat(m);
    const log = m.ch === 'global' || m.ch === 'whisper' ? $('#lobbychat') : $('#roomchat');
    const from = el('span', { class: 'cfrom' });
    liveText(from, () => (m.ch === 'whisper' ? `${m.from} → ${m.to}` : m.ch === 'team' ? `[${tr('Team')}] ${m.from}` : m.from) + ': ');
    const line = el('div', { class: 'cline ' + m.ch }, el('span', { class: 'cts', text: new Date(m.ts * 1000).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) + ' ' }),
      from, el('span', { text: m.text }));
    log.append(line);
    while (log.children.length > 200) log.firstChild.remove();
    log.scrollTop = log.scrollHeight;
  }

  async loadLevels() {
    if (!this.levels) this.levels = await api('/api/levels');
    return this.levels;
  }

  async loadLevelsInto(sel) {
    this.levels = null;
    const lv = await this.loadLevels();
    sel.replaceChildren(el('option', { value: 'skirmish:random', text: tr('Random map') }),
      el('optgroup', { label: tr('Campaign maps') }, ...lv.campaign.map(l => el('option', { value: l.id, text: `${l.campaign}. ${tr(l.name)} (${tr(this.defs.ages[l.startAge].name)})` }))),
      el('optgroup', { label: tr('Player-made maps') }, ...(lv.custom || []).map(l => el('option', { value: l.id, text: tr('{level} by {author} ({n}p)', { level: l.name, author: l.author, n: l.maxPlayers }) }))));
  }

  async loadCampaign() {
    const lv = await this.loadLevels();
    const done = (this.me && this.me.stats && this.me.stats.campaign) || 0;
    const grid = $('#campgrid');
    grid.replaceChildren(...lv.campaign.map(l => {
      const a0 = this.defs.ages[l.startAge], a1 = this.defs.ages[l.maxAge];
      const card = el('button', { class: 'campcard theme-' + l.theme + (l.campaign <= done ? ' done' : '') },
        el('div', { class: 'num', text: romanNum(l.campaign) }),
        el('div', { class: 'title', text: tr(l.name) }),
        el('div', { class: 'ages', text: a0.name === a1.name ? tr(a0.name) : `${tr(a0.name)} → ${tr(a1.name)}` }),
        el('div', { class: 'desc', text: tr(l.description) }),
        el('div', { class: 'obj', text: `${objectiveText(l.objective, this.defs, l.maxAge)} · ${l.opponents > 1 ? tr('{n} opponents', { n: l.opponents }) : tr('{n} opponent', { n: l.opponents })} · ${tr(DIFFICULTIES.find(d => d[0] === l.difficulty)?.[1] || l.difficulty).toLowerCase()}` }));
      card.addEventListener('click', () => { sfx('click'); this.net.send({ t: 'quick', level: l.id, diff: $('#campdiff').value, mapSize: $('#campsize').value || undefined }); });
      return card;
    }));
  }

  async loadSkirmish() {
    const lv = await this.loadLevels();
    const ages = this.defs.ages.map((a, i) => el('option', { value: i, text: `${romanNum(i + 1)}. ${tr(a.name)}` }));
    $('#skstart').replaceChildren(...ages.map(o => o.cloneNode(true)));
    $('#skmax').replaceChildren(...ages);
    $('#skmax').value = 4;
    $('#sktheme').replaceChildren(...THEMES.map(t => el('option', { value: t, text: tr(t)[0].toUpperCase() + tr(t).slice(1) })));
    $('#skmap').replaceChildren(el('option', { value: 'random', text: tr('Random map') }),
      ...lv.campaign.map(l => el('option', { value: l.id, text: tr(l.name) })), ...(lv.custom || []).map(l => el('option', { value: l.id, text: tr('{level} by {author}', { level: l.name, author: l.author }) })));
  }

  startSkirmish() {
    initAudio(); sfx('click');
    const map = $('#skmap').value;
    const opp = +$('#skopp').value, diff = $('#skdiff').value;
    const mapSize = $('#sksize').value;
    if (map !== 'random') { this.net.send({ t: 'quick', level: map, opp, diff, mapSize }); return; }
    const start = +$('#skstart').value; let max = +$('#skmax').value; if (max < start) max = start;
    this.net.send({ t: 'quick', opp, diff, mapSize, skirmish: { theme: $('#sktheme').value, startAge: start, maxAge: max, seed: Math.floor(Math.random() * 1e9), water: $('#skwater').value / 100, mapType: $('#skmaptype').value } });
  }

  renderLobby(m) {
    this.lobby = m;
    $('#roomlist').replaceChildren(...(m.rooms.length ? m.rooms.map(r => el('div', { class: 'roomrow' },
      el('div', {}, el('b', { text: say(r.name) }), el('div', { class: 'fine', text: tr('{level} · {size}×{size} · host {host}', { level: say(r.level), size: r.size, host: r.host }) })),
      el('div', { class: 'fine', text: `${r.players}/${r.max} · ${tr(ROOM_STATES[r.state] || r.state)}` }),
      r.state === 'lobby' && r.open > 0 ? el('button', { class: 'btn small', text: tr('Join'), onclick: () => this.net.send({ t: 'join', room: r.id }) }) : el('span', { text: '' })))
      : [el('div', { class: 'fine', text: tr('No battles yet — create one!') })]));
    $('#onlinelist').replaceChildren(...m.online.map(n => el('div', { class: 'who', text: n, title: tr('Click to whisper'), onclick: () => { $('#lobbychatin').value = `/w ${n} `; $('#lobbychatin').focus(); } })));
  }

  renderRoom(r) {
    $('#roomtitle').textContent = say(r.name);
    $('#roomlevel').textContent = tr('{level} — {from} to {to} · {objective} · {w}×{h} map', { level: say(r.level.name), from: tr(this.defs.ages[r.level.startAge].name), to: tr(this.defs.ages[r.level.maxAge].name),
      objective: objectiveText(r.level.objective, this.defs, r.level.maxAge), w: r.level.width, h: r.level.height });
    const host = r.host === this.me.name;
    $('#startbtn').classList.toggle('hidden', !host);
    $('#slots').replaceChildren(...r.slots.map((s, i) => {
      const team = el('select', { disabled: !(host || s.name === this.me.name) || s.kind === 'closed' ? '' : null },
        ...[1, 2, 3, 4, 5, 6, 7, 8].map(t => el('option', { value: t, text: tr('Team {n}', { n: t }), selected: s.team === t ? '' : null })));
      team.addEventListener('change', () => {
        if (s.name === this.me.name) this.net.send({ t: 'team', team: +team.value });
        else this.net.send({ t: 'slot', slot: i, kind: s.kind === 'human' ? 'open' : s.kind, team: +team.value, diff: s.diff });
      });
      const kind = el('select', { disabled: host && s.name !== this.me.name ? null : '' },
        ...[['open', N_('Open')], ['ai', N_('Computer')], ['closed', N_('Closed')]].map(([v, t]) => el('option', { value: v, text: tr(t), selected: s.kind === v ? '' : null })),
        s.kind === 'human' ? el('option', { value: 'human', text: tr('Player'), selected: '' }) : null);
      kind.addEventListener('change', () => this.net.send({ t: 'slot', slot: i, kind: kind.value, team: s.team, diff: 'normal' }));
      let diff = null;
      if (s.kind === 'ai') {
        diff = el('select', { disabled: host ? null : '' }, ...DIFFICULTIES.map(([d, label]) => el('option', { value: d, text: tr(label), selected: s.diff === d ? '' : null })));
        diff.addEventListener('change', () => this.net.send({ t: 'slot', slot: i, kind: 'ai', team: s.team, diff: diff.value }));
      }
      return el('tr', {}, el('td', {}, el('span', { class: 'swatch', style: `background:${TEAM[i]}` }), ` ${tr(TEAM_NAMES[i])}`),
        el('td', { text: s.name || (s.kind === 'open' ? tr('Waiting for player…') : '—') }), el('td', {}, team), el('td', {}, kind, diff));
    }));
  }

  startGame(m) {
    if (this.game) this.game.destroy();
    $('#demobanner').classList.toggle('hidden', !m.demo);
    if (m.demo) liveText($('#demotitle'), () => say(m.level.name));
    $('#screens').classList.add('hidden');
    $('#bg').classList.add('hidden');
    if (this.bgRaf) cancelAnimationFrame(this.bgRaf);
    this.game = new GameClient(this, m);
  }

  leaveGame(sent) {
    if (!sent) this.net.send({ t: 'leave' });
    $('#demobanner').classList.add('hidden');
    if (this.game) this.game.destroy();
    this.game = null; this.room = null;
    $('#overlay').classList.add('hidden');
    $('#screens').classList.remove('hidden');
    $('#bg').classList.remove('hidden');
    this.show('menu');
    playMusic('menu');
    this.renderWho();
    this.backdrop();
  }

  // Settings opened from inside a game are shown above the game layer.
  showSettings() {
    $('#overlay').classList.add('hidden');
    $('#screens').classList.remove('hidden');
    $('#screens').classList.toggle('ingame', !!this.game);
    this.show('settings');
  }

  closeSettings() {
    $('#screens').classList.remove('ingame');
    if (this.game) { $('#screens').classList.add('hidden'); this.screen = 'game'; } else this.show('menu');
  }

  loadSettings() {
    const reg = this.me && !this.me.guest;
    $('#security').classList.toggle('hidden', !reg);
    if (reg) api('/api/me').then((me) => {
      $('#mfastatus').textContent = me.mfaEnabled ? (me.mfaRequired ? tr('Two-factor sign-in is enabled. (required by the administrator)') : tr('Two-factor sign-in is enabled.')) : tr('Two-factor sign-in is off.');
      $('#mfaon').classList.toggle('hidden', !!me.mfaEnabled);
      $('#mfaoff').classList.toggle('hidden', !me.mfaEnabled || !!me.mfaRequired);
      $('#mfaoffcode').classList.toggle('hidden', !me.mfaEnabled || !!me.mfaRequired);
    }).catch(() => {});
    const s = audioSettings();
    $('#vmaster').value = s.master * 100; $('#vsfx').value = s.sfx * 100; $('#vmusic').value = s.music * 100; $('#vmute').checked = s.muted;
  }

  async loadScores() {
    const lv = await this.loadLevels();
    const sel = $('#scorelevel');
    const level = sel.value;
    while (sel.options.length > 1) sel.remove(1);
    for (const l of lv.campaign) sel.append(el('option', { value: l.id, text: `${l.campaign}. ${tr(l.name)}` }));
    sel.value = level;
    const [leaders, scores] = await Promise.all([api('/api/leaderboard'), api('/api/scores?level=' + encodeURIComponent(sel.value))]);
    $('#leaders').replaceChildren(el('tr', {}, ...[N_('Lord'), N_('Wins'), N_('Games'), N_('Best'), N_('Campaign')].map(h => el('th', { text: tr(h) }))),
      ...leaders.map(u => el('tr', {}, el('td', { text: u.name }), el('td', { text: u.wins }), el('td', { text: u.games }), el('td', { text: u.bestScore }), el('td', { text: `${u.campaign}/17` }))));
    $('#scoretable').replaceChildren(el('tr', {}, ...[N_('Lord'), N_('Score'), N_('Level'), N_('Age'), N_('Result'), N_('Date')].map(h => el('th', { text: tr(h) }))),
      ...scores.map(s => el('tr', {}, el('td', { text: s.name }), el('td', { text: s.score }), el('td', { text: levelName(lv, s.level) }), el('td', { text: tr(this.defs.ages[s.age].name) }),
        el('td', { text: s.won ? tr('Victory') : tr('Defeat') }), el('td', { text: new Date(s.date).toLocaleDateString(locale()) }))));
  }

  // animated map behind the menus
  async backdrop() {
    const cv = $('#bgview');
    if (!this.bg) this.bg = new Renderer(cv);
    try {
      if (!this.bgMap) {
        const themes = ['temperate', 'tropical', 'winter', 'desert'];
        const lvl = await api('/api/generate', { method: 'POST', body: { theme: themes[Math.floor(Math.random() * themes.length)], size: 48, startAge: 0, maxAge: 0, seed: Math.floor(Math.random() * 1e6), water: 0.35, players: 2 } });
        this.bgMap = lvl;
        this.bg.setMap({ w: lvl.width, h: lvl.height, tiles: lvl.tiles, theme: lvl.theme });
        this.bgEnts = (lvl.objects || []).filter(o => this.defs.resources[o.k]).map((o, i) => ({ i, k: 2, t: o.k, o: -1, x: o.x + 0.5, y: o.y + 0.5, v: i % 6, hp: 1 }));
        this.bg.zoom = 1.1;
        this.bg.centerOn(lvl.width / 2, lvl.height / 2);
      }
    } catch (e) { return; }
    let last = performance.now(), t0 = last;
    const loop = (ts) => {
      this.bgRaf = requestAnimationFrame(loop);
      const dt = Math.min(0.1, (ts - last) / 1000); last = ts;
      const t = (ts - t0) / 1000;
      const w = this.bgMap.width;
      this.bg.centerOn(w / 2 + Math.cos(t * 0.03) * w * 0.25, w / 2 + Math.sin(t * 0.03) * w * 0.25);
      this.bg.draw({ ents: this.bgEnts, fastBuild: false }, dt);
    };
    if (this.bgRaf) cancelAnimationFrame(this.bgRaf);
    this.bgRaf = requestAnimationFrame(loop);
  }
}

function levelName(lv, id) {
  const l = lv.campaign.find(x => x.id === id) || (lv.custom || []).find(x => x.id === id);
  return l ? (l.campaign ? tr(l.name) : l.name) : id === 'skirmish' ? tr('Skirmish') : id;
}

const ROOM_STATES = { lobby: N_('lobby'), playing: N_('playing'), done: N_('done') };

function prettyErr(m) {
  return { 'not enough resources': tr('Not enough resources'), 'cannot build there': tr('Cannot build there'), 'queue full': tr('Queue is full'), 'not available in your age': tr('Not available in your age') }[m] || say(m);
}

// The app object is only exposed for development and automated tests; the
// signing key lives in a closure inside it either way.
const app = new App();
if (new URLSearchParams(location.search).has('dev')) window.app = app;
