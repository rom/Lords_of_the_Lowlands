// Text that comes from the server: its answers, and names it makes up. The
// server speaks English to everyone, so it is translated here, by its English
// text. That way two players in one battle can each have their own language.
import { N_, t, lang } from './i18n.js';

// {…} stands for whatever the server or a player put there.
const TEMPLATES = [
  N_('saved game is damaged: {why}'),
  N_('unknown map size {what}'),
  N_('unknown theme {what}'),
  N_('unknown map type {what}'),
  N_('unknown objective {what}'),
  N_('unknown object kind {what}'),
  N_('invalid start resource {n}'),
  N_('invalid tile at {n}'),
  N_('map size must be between {a} and {b}'),
  N_('Demo: {age} {type}'),
  N_('Quick save: {name}'),
  N_('{name}\'s battle'),
  N_('{name} (copy)'),
  N_('{level} — {time}'),
];

// The ones that never vary. Listed so the test knows them; t() finds them.
export const FIXED = [
  // accounts
  N_('rate limit exceeded'), N_('cross-origin request refused'), N_('content-type must be application/json'),
  N_('invalid JSON body'), N_('trailing data'), N_('not logged in'), N_('log in first'),
  N_('too many attempts, try later'), N_('registration is closed on this server; ask an administrator for an account'),
  N_('Your account awaits approval by an administrator.'), N_('your account awaits approval by an administrator'),
  N_('this account has been blocked'), N_('authenticator code required'), N_('invalid authenticator code'),
  N_('code already used'), N_('guest play is disabled on this server'), N_('name is registered or in use'),
  N_('log in with an account first'), N_('start MFA setup first'), N_('invalid code — check your authenticator\'s clock'),
  N_('could not save'), N_('MFA is not enabled'), N_('MFA is required for this account'), N_('invalid code'),
  N_('name already taken'), N_('name must be 3-20 letters, digits, _ or -'), N_('password must be 8-128 characters'),
  N_('invalid name or password'), N_('not found'), N_('forbidden'), N_('limit reached'), N_('invalid value'),
  N_('your account was changed by an administrator'), N_('your password was reset by an administrator'),
  N_('your account was removed'), N_('you were disconnected by an administrator'), N_('logged in from another window'),
  // levels
  N_('document not found'), N_('level not found'), N_('log in with an account to save levels'), N_('could not delete'),
  N_('bad level'), N_('no such player'), N_('level name required'), N_('invalid age range'),
  N_('survive objective needs 1..120 minutes'), N_('advance objective needs maxAge > startAge'), N_('invalid difficulty'),
  N_('maxPlayers must be 2..8'), N_('tiles length does not match dimensions'), N_('too many objects'),
  N_('object out of bounds'), N_('level needs 2..8 start positions'), N_('start position too close to edge'),
  N_('start position on impassable terrain'), N_('this map was drawn by hand and has a fixed size'),
  // rooms, chat and saved games
  N_('not in a room'), N_('you are sending messages too fast'), N_('player is not online'), N_('unknown level'),
  N_('no such room'), N_('leave your current room first'), N_('game already started'), N_('room is full'),
  N_('server is full, try later'), N_('only the host can change slots'), N_('bad slot'), N_('slot is taken by a player'),
  N_('only the host can start'), N_('need at least two players (add an AI)'), N_('everyone is on the same team'),
  N_('register an account to save games'), N_('please wait before saving again'), N_('you are not in a game'),
  N_('the game is not running'), N_('save slots full — delete an old save first'),
  N_('register an account to use saved games'), N_('saved game not found'), N_('no such save'),
  N_('log in with an account to use saved games'), N_('demo mode is disabled on this server'),
  N_('no demo available right now'), N_('could not start the demo'),
  N_('You were removed from the game by the anti-cheat system.'),
  N_('Unusual activity detected from your client. Further violations will remove you from the game.'),
  N_('corrupt save'), N_('incompatible save'), N_('corrupt player'), N_('corrupt entity'), N_('unknown unit'),
  N_('corrupt unit owner'), N_('unknown building'), N_('corrupt queue'), N_('unknown resource'), N_('unknown entity kind'),
  // messages the server could not read
  N_('message too large'), N_('malformed message'), N_('unknown message type'), N_('bad difficulty'), N_('value out of range'),
  N_('unknown map size'), N_('field too long'), N_('empty chat message'), N_('whisper needs recipient'),
  N_('unknown chat channel'), N_('bad slot kind'), N_('bad signature'), N_('malformed command'), N_('missing command'),
  N_('too many units'), N_('bad command argument'), N_('too many hashes'), N_('bad hash'), N_('bad save id'),
  N_('bad skirmish options'),
  // commands
  N_('not your entity'), N_('not enough resources'), N_('invalid command'), N_('cannot build there'), N_('queue full'),
  N_('not available in your age'), N_('need 1..8 players'), N_('level has too few start positions'),
  // map types, in the demo's name
  N_('inland'), N_('coastal'), N_('riverland'), N_('lakes'), N_('highland'),
];

const patterns = TEMPLATES.map((text) => ({
  text,
  re: new RegExp('^' + text.split(/\{\w+\}/).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(.+)') + '$'),
  keys: [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]),
}));

/** A server text in the player's language, or as it came if it is not known. */
export function say(msg) {
  const text = String(msg ?? '');
  if (lang() === 'en') return text;
  const known = t(text);
  if (known !== text) return known;
  for (const p of patterns) {
    const m = p.re.exec(text);
    if (m) return t(p.text, Object.fromEntries(p.keys.map((k, i) => [k, say(m[i + 1])])));
  }
  return text;
}
