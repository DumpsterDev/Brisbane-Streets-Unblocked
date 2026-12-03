// The voice follows the body (2026-10-18, the owner: "some characters look like a female but speak in a man voice").
// Every voice id says who it is: a woman's voice has _f in its name (aus_f_mid_3, police_f, crackhead_f, ch_au_f1,
// tourist_uk_f, operator_f...), the 2026 characters' voices carry their gender and age (src/characters2026.js
// VOICES26); everything else is a man's. When the game knows the speaker's body (look.female / look.age), a voice of the
// other gender is swapped for the nearest one of the right gender (the same role: police_m <-> police_f, a crackhead's,
// a tourist's, a 2026 newcomer's partner; else a crowd voice of their age band), stable per speaker key.
//   voiceGender(v) -> 'female' | 'male'      voiceBand(v) -> 'young' | 'mid' | 'old' | ''
//   fitsBody(v, female, age, strictAge) -> true when the voice could be this body's (its gender; with strictAge also a
//                                          crowd voice's age band - the audit counts those, the game only swaps genders)
//   matchVoice(v, female, age, key) -> v when it fits, else the stand-in (stats.swapped counts them)
import { VOICES26 } from '../characters2026.js';

const FEM = /_f(_|\d|$)/;
export function voiceGender(v) {
  const s = String(v || '');
  if (VOICES26[s]?.gender) return VOICES26[s].gender;
  return FEM.test(s) ? 'female' : 'male';
}
export function voiceBand(v) {
  const s = String(v || '');
  if (VOICES26[s]?.age) { const a = VOICES26[s].age; return a >= 58 ? 'old' : a < 30 ? 'young' : 'mid'; }
  const m = /_(young|mid|old)(_|$)/.exec(s);
  return m ? m[1] : s.startsWith('tradie_m') ? 'mid' : '';
}
export const bandOfAge = a => (a == null ? '' : a >= 58 ? 'old' : a < 30 ? 'young' : 'mid');
const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
// the crowd's native en-au voices by gender and age band (ai/data/archetypes.json default_voices, the recorded ones)
export const CROWD_BANDS = {
  m_young: ['aus_m_young', 'aus_m_young_2', 'aus_m_young_3', 'aus_m_young_4'],
  m_mid: ['aus_m_mid', 'aus_m_mid_2', 'aus_m_mid_3', 'aus_m_mid_4', 'aus_m_mid_5', 'aus_m_mid_6', 'aus_m_mid_7', 'aus_m_mid_8', 'aus_m_mid_9'],
  m_old: ['aus_m_old', 'aus_m_old_2', 'aus_m_old_3', 'aus_m_old_4'],
  f_young: ['aus_f_young', 'aus_f_young_2', 'aus_f_young_3', 'aus_f_young_4'],
  f_mid: ['aus_f_mid', 'aus_f_mid_2', 'aus_f_mid_3', 'aus_f_mid_4', 'aus_f_mid_5', 'aus_f_mid_6', 'aus_f_mid_7', 'aus_f_mid_8', 'aus_f_mid_9', 'aus_f_mid_10',
    'aus_f_mid_11', 'aus_f_mid_12', 'aus_f_mid_13', 'aus_f_mid_14'],
  f_old: ['aus_f_old', 'aus_f_old_2', 'aus_f_old_3'],
};
// the same role in the other gender (the 2026 newcomers' pairs: src/characters2026.js ROSTER companions)
const PAIR = {
  police_m: 'police_f', police_f: 'police_m', tourist_us_m: 'tourist_us_f', tourist_us_f: 'tourist_us_m', tourist_uk_m: 'tourist_uk_f', tourist_uk_f: 'tourist_uk_m',
  crackhead_m: 'crackhead_f', crackhead_f: 'crackhead_m', ch_au_f1: 'ch_au_m1', ch_au_f2: 'ch_au_m2',
  v26_intl_co_m: 'v26_intl_co_f', v26_intl_co_f: 'v26_intl_co_m', v26_intl_ar_m: 'v26_intl_ar_f', v26_intl_ar_f: 'v26_intl_ar_m',
  v26_intl_kr_m: 'v26_intl_kr_f', v26_intl_kr_f: 'v26_intl_kr_m', v26_intl_vn_m: 'v26_intl_vn_f', v26_intl_vn_f: 'v26_intl_vn_m',
  v26_tourist_cn_m: 'v26_tourist_cn_f', v26_tourist_cn_f: 'v26_tourist_cn_m', v26_rideshare_co: 'v26_student_co', v26_student_co: 'v26_rideshare_co',
  v26_rideshare_in: 'v26_local_in', v26_student_in: 'v26_local_in', v26_local_in: 'v26_student_in',
};
const CRACK_M = ['ch_au_m1', 'ch_au_m2', 'ch_au_m3'], CRACK_F = ['ch_au_f1', 'ch_au_f2'];
export const voiceStats = { checked: 0, swapped: 0, last: [] };
/** could voice v be this body's? (female: true / false / undefined = unknown; age: years or undefined) */
export function fitsBody(v, female, age, strictAge = false) {
  if (!v || typeof female !== 'boolean') return true;
  if ((voiceGender(v) === 'female') !== female) return false;
  if (!strictAge) return true;
  const vb = voiceBand(v), ab = bandOfAge(age);
  return !(vb && ab && /^aus_/.test(v) && vb !== ab);               // (the crowd voices come in age bands; a role voice doesn't)
}
/** v, or the voice of the right gender (and band) that stands in for it on this body */
export function matchVoice(v, female, age, key = '') {
  voiceStats.checked++;
  if (fitsBody(v, female, age)) return v;
  const g = female ? 'f' : 'm';
  let out = null;
  const pair = PAIR[v];
  if (pair && voiceGender(pair) === (female ? 'female' : 'male')) out = pair;
  else if (/^ch_au_m/.test(v) || /^ch_au_f/.test(v)) { const p = female ? CRACK_F : CRACK_M; out = p[hash(String(key || v)) % p.length]; }
  else {
    const band = bandOfAge(age) || voiceBand(v) || 'mid';
    const pool = CROWD_BANDS[`${g}_${band}`] || CROWD_BANDS[`${g}_mid`];
    out = pool[hash(String(key || v)) % pool.length];
  }
  voiceStats.swapped++;
  voiceStats.last.push([v, out, female, age]); if (voiceStats.last.length > 20) voiceStats.last.shift();
  return out;
}
