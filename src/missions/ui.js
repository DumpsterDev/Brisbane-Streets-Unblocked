// DOM side of the missions: HUD panel, giver prompt, mission card, result screen, mission list (big map + J journal),
// big callouts and the minigame widgets. Styles are injected once from here (no extra CSS file to load).
// Every per-frame setter only touches the DOM when a value changes.
import { iconCanvas } from './icons.js';

const CSS = `
.msn { font-family: "Segoe UI", Arial, sans-serif; color: #fff; text-shadow: 0 1px 3px rgba(0,0,0,.8); pointer-events: none; }
.msn-hidden { display: none !important; }
#msn-hud { position: fixed; left: 18px; top: 16px; width: 370px; padding: 10px 14px 12px; background: rgba(0,0,0,.5); border-left: 4px solid #f2c418; border-radius: 6px; z-index: 6; }
#msn-hud .top { display: flex; align-items: center; gap: 8px; }
#msn-hud .top canvas { width: 26px; height: 26px; flex: none; }
#msn-hud .lab { font-size: 11px; letter-spacing: 2px; color: #f2c418; flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#msn-hud .timer { font: 800 22px "Segoe UI", Arial; letter-spacing: 1px; min-width: 64px; text-align: right; }
#msn-hud .timer.warn { color: #ff6b5a; animation: msnPulse .5s infinite alternate; }
#msn-hud .tlab { font-size: 9px; letter-spacing: 1.5px; opacity: .75; text-align: right; margin-top: -3px; }
#msn-hud .obj { font-size: 17px; font-weight: 700; margin-top: 4px; line-height: 1.25; }
#msn-hud .sub { font-size: 13px; opacity: .85; margin-top: 3px; line-height: 1.3; }
#msn-hud .dist { font-size: 13px; margin-top: 5px; color: #ffe27a; }
#msn-hud .meter { display: flex; align-items: center; gap: 8px; margin-top: 6px; font-size: 11px; letter-spacing: 1px; }
#msn-hud .meter .ml { width: 78px; white-space: nowrap; overflow: hidden; }
#msn-hud .meter .tr { flex: 1; height: 10px; background: rgba(255,255,255,.2); border-radius: 5px; overflow: hidden; }
#msn-hud .meter .fl { height: 100%; width: 0; border-radius: 5px; transition: width .12s; }
#msn-hud .meter .mt { width: 74px; text-align: right; font-weight: 700; }
#msn-hud .counter { font-size: 15px; font-weight: 800; margin-top: 6px; color: #9fe38b; }
@keyframes msnPulse { from { opacity: 1 } to { opacity: .45 } }
#msn-hint { position: fixed; left: 50%; bottom: 164px; transform: translateX(-50%); padding: 6px 14px; background: rgba(122,31,61,.85); border: 1px solid rgba(242,196,24,.6); border-radius: 6px; font-size: 15px; font-weight: 600; z-index: 6; white-space: nowrap; }
#msn-prompt { position: fixed; left: 50%; bottom: 164px; transform: translateX(-50%); padding: 7px 16px; background: rgba(0,0,0,.62); border: 1px solid rgba(242,196,24,.8); border-radius: 8px; font-size: 16px; font-weight: 700; z-index: 6; display: flex; gap: 10px; align-items: center; }
#msn-prompt canvas { width: 28px; height: 28px; }
#msn-prompt b, .msn kbd { display: inline-block; min-width: 20px; padding: 1px 6px; margin: 0 2px; border-radius: 4px; background: #f2c418; color: #2a1405; text-shadow: none; font: 800 13px "Segoe UI", Arial; text-align: center; }
#msn-big { position: fixed; left: 50%; top: 36%; transform: translate(-50%, -50%) scale(1); font: 900 44px "Segoe UI", Arial; letter-spacing: 2px; color: #f2c418; text-shadow: 3px 3px 0 #7a1f3d, 0 0 18px rgba(0,0,0,.6); z-index: 7; white-space: nowrap; transition: opacity .25s, transform .25s; opacity: 0; }
#msn-big.on { opacity: 1; transform: translate(-50%, -50%) scale(1.08); }
#msn-toast, #msn-sub { position: fixed; left: 50%; transform: translateX(-50%); z-index: 6; text-align: center; }
#msn-toast { top: 30%; font: 800 24px "Segoe UI", Arial; color: #f2c418; transition: opacity .4s; opacity: 0; }
#msn-sub { bottom: 70px; font-size: 20px; font-weight: 600; max-width: 70vw; }
#msn-card { position: fixed; right: 32px; top: 50%; transform: translateY(-50%); width: 390px; padding: 18px 20px 16px; background: linear-gradient(160deg, rgba(122,31,61,.94), rgba(18,26,44,.94)); border: 1px solid rgba(242,196,24,.55); border-radius: 14px; box-shadow: 0 8px 30px rgba(0,0,0,.5); z-index: 8; }
#msn-card .hd { display: flex; gap: 12px; align-items: center; }
#msn-card .hd canvas { width: 58px; height: 58px; flex: none; }
#msn-card .kick { font-size: 11px; letter-spacing: 2px; color: #f2c418; }
#msn-card h3 { margin: 2px 0 2px; font: 900 25px "Segoe UI", Arial; letter-spacing: .5px; }
#msn-card .where { font-size: 13px; opacity: .85; }
#msn-card .blurb { font-size: 14px; line-height: 1.45; margin: 12px 0 10px; opacity: .95; }
#msn-card .pay { font: 900 26px "Segoe UI", Arial; color: #9fe38b; }
#msn-card .pay span { font: 600 12px "Segoe UI", Arial; color: #fff; opacity: .75; margin-left: 6px; }
#msn-card .best { font-size: 12px; opacity: .8; margin-top: 2px; }
#msn-card .keys { margin-top: 12px; font-size: 14px; font-weight: 700; display: flex; gap: 16px; }
#msn-card .cd { margin-top: 10px; font-weight: 800; color: #ffb060; }
#msn-card .dots { letter-spacing: 2px; }
#msn-result { position: fixed; left: 50%; top: 46%; transform: translate(-50%, -50%); width: 440px; padding: 20px 24px 16px; background: rgba(8,12,22,.9); border-radius: 16px; border: 2px solid #f2c418; box-shadow: 0 10px 40px rgba(0,0,0,.6); z-index: 8; text-align: center; animation: msnIn .35s ease-out; }
#msn-result.fail { border-color: #ff6b5a; }
@keyframes msnIn { from { transform: translate(-50%, -50%) scale(.8); opacity: 0 } to { transform: translate(-50%, -50%) scale(1); opacity: 1 } }
#msn-result .banner { font: 900 34px "Segoe UI", Arial; letter-spacing: 3px; color: #f2c418; text-shadow: 3px 3px 0 #7a1f3d; }
#msn-result.fail .banner { color: #ff6b5a; text-shadow: 3px 3px 0 #3a0a0a; }
#msn-result .head { font: 800 16px "Segoe UI", Arial; letter-spacing: 2px; color: #9fe38b; margin-top: 2px; }
#msn-result .ttl { font-size: 13px; opacity: .75; margin-top: 4px; }
#msn-result .reason { font-size: 15px; line-height: 1.4; margin: 12px 0 4px; }
#msn-result table { width: 100%; margin: 12px 0 4px; border-collapse: collapse; font-size: 15px; }
#msn-result td { padding: 3px 4px; text-align: left; color: #fff; font-weight: 400; }
#msn-result td:last-child { text-align: right; font-weight: 700; }
#msn-result tr.tot td { border-top: 1px solid rgba(255,255,255,.3); font: 900 24px "Segoe UI", Arial; color: #9fe38b; padding-top: 6px; }
#msn-result ul { text-align: left; margin: 8px 0 0; padding-left: 18px; font-size: 13px; opacity: .9; line-height: 1.45; }
#msn-result .badge { display: inline-block; margin-top: 8px; padding: 3px 10px; border-radius: 12px; background: #f2c418; color: #2a1405; font: 900 12px "Segoe UI", Arial; letter-spacing: 1px; text-shadow: none; }
#msn-result .keys { margin-top: 12px; font-size: 13px; opacity: .8; }
#msn-list { position: fixed; right: 22px; top: 22px; bottom: 22px; width: 380px; overflow: auto; padding: 14px 14px 10px; background: rgba(8,12,22,.88); border: 1px solid rgba(242,196,24,.5); border-radius: 12px; z-index: 11; pointer-events: auto; }
#msn-list h3 { margin: 0 0 8px; font: 900 20px "Segoe UI", Arial; letter-spacing: 2px; color: #f2c418; display: flex; justify-content: space-between; align-items: baseline; }
#msn-list h3 span { font: 600 12px "Segoe UI", Arial; color: #9fe38b; letter-spacing: 0; }
#msn-list .row { display: flex; gap: 10px; align-items: center; padding: 7px 6px; border-radius: 8px; cursor: pointer; }
#msn-list .row:hover, #msn-list .row.gps { background: rgba(242,196,24,.14); }
#msn-list .row canvas { width: 36px; height: 36px; flex: none; }
#msn-list .row .k { width: 18px; font: 800 13px "Segoe UI", Arial; color: #f2c418; text-align: center; }
#msn-list .row .mid { flex: 1; min-width: 0; }
#msn-list .row .t { font-weight: 800; font-size: 15px; }
#msn-list .row .p { font-size: 11px; opacity: .75; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#msn-list .row .r { text-align: right; font-size: 12px; white-space: nowrap; }
#msn-list .row .r .st { font-weight: 800; }
#msn-list .st.ready { color: #9fe38b; } #msn-list .st.cooldown { color: #ffb060; } #msn-list .st.locked { color: #999; } #msn-list .st.active { color: #6fd0ff; }
#msn-list .foot { font-size: 11px; opacity: .7; margin-top: 8px; line-height: 1.5; }
#msn-list .stats { font-size: 12px; opacity: .85; margin: 6px 0 2px; line-height: 1.5; }
.msn-w { position: fixed; left: 50%; bottom: 200px; transform: translateX(-50%); z-index: 6; }
.msn-chug { width: 440px; padding: 10px 14px 12px; background: rgba(0,0,0,.55); border-radius: 10px; border: 1px solid rgba(242,196,24,.5); }
.msn-chug .t { display: flex; justify-content: space-between; font: 800 14px "Segoe UI", Arial; letter-spacing: 1px; }
.msn-chug .g { position: relative; height: 26px; margin: 8px 0; background: linear-gradient(90deg, #5a1a1a, #7a3a1a 30%, #7a3a1a 70%, #5a1a1a); border-radius: 13px; overflow: hidden; }
.msn-chug .g.lock { filter: grayscale(1) brightness(.6); }
.msn-chug .z { position: absolute; top: 0; bottom: 0; background: rgba(242,196,24,.75); }
.msn-chug .zp { position: absolute; top: 0; bottom: 0; background: #fff6c8; }
.msn-chug .n { position: absolute; top: -2px; bottom: -2px; width: 5px; margin-left: -2px; background: #fff; box-shadow: 0 0 8px #fff; border-radius: 3px; }
.msn-chug .b { display: flex; align-items: center; gap: 8px; font-size: 12px; margin-top: 4px; }
.msn-chug .b span { width: 44px; }
.msn-chug .b .tr { flex: 1; height: 12px; background: rgba(255,255,255,.15); border-radius: 6px; overflow: hidden; }
.msn-chug .b .fl { height: 100%; border-radius: 6px; }
.msn-chug .m { text-align: center; font: 900 18px "Segoe UI", Arial; color: #fff6c8; height: 22px; margin-top: 4px; }
.msn-kick { width: 420px; padding: 10px 14px; background: rgba(0,0,0,.55); border-radius: 10px; border: 1px solid rgba(255,255,255,.3); }
.msn-kick .t { display: flex; justify-content: space-between; font: 800 14px "Segoe UI", Arial; }
.msn-kick .row { display: flex; align-items: center; gap: 10px; margin-top: 8px; font-size: 12px; letter-spacing: 1px; }
.msn-kick .row > span { width: 50px; }
.msn-kick .aim { position: relative; flex: 1; height: 14px; background: rgba(255,255,255,.15); border-radius: 7px; }
.msn-kick .aim .c { position: absolute; left: 50%; top: -3px; bottom: -3px; width: 2px; background: rgba(255,255,255,.5); }
.msn-kick .aim .a { position: absolute; top: -5px; width: 0; height: 0; margin-left: -8px; border: 8px solid transparent; border-top: 12px solid #f2c418; }
.msn-kick .pw { position: relative; flex: 1; height: 16px; background: rgba(255,255,255,.12); border-radius: 8px; overflow: hidden; }
.msn-kick .pw .sw { position: absolute; top: 0; bottom: 0; background: rgba(111,227,120,.35); }
.msn-kick .pw .sh { position: absolute; top: 0; bottom: 0; right: 0; background: rgba(255,80,80,.35); }
.msn-kick .pw .fl { position: absolute; left: 0; top: 0; bottom: 0; background: linear-gradient(90deg, #f2c418, #ff8a3c); }
.msn-kick .wind { font-weight: 800; color: #9fd0ff; }
.msn-kick .m { text-align: center; font: 900 16px "Segoe UI", Arial; height: 20px; margin-top: 6px; color: #ffe27a; }
.msn-ring { position: fixed; left: 50%; top: 50%; width: 120px; height: 120px; margin: -60px 0 0 -60px; z-index: 6; }
.msn-ring .o { position: absolute; inset: 0; border: 5px solid #ff4040; border-radius: 50%; box-shadow: 0 0 16px #ff4040; }
.msn-ring .i { position: absolute; inset: 34px; border: 4px solid rgba(255,255,255,.85); border-radius: 50%; }
.msn-ring .x { position: absolute; left: 0; right: 0; top: 50%; transform: translateY(-50%); text-align: center; font: 900 20px "Segoe UI", Arial; color: #fff; }
.msn-rhythm { width: 140px; height: 140px; bottom: 170px; }
.msn-rhythm .o { position: absolute; left: 50%; top: 50%; width: 60px; height: 60px; margin: -30px 0 0 -30px; border: 4px solid #f2c418; border-radius: 50%; }
.msn-rhythm .i { position: absolute; left: 50%; top: 50%; width: 60px; height: 60px; margin: -30px 0 0 -30px; border: 4px solid rgba(255,255,255,.8); border-radius: 50%; }
.msn-rhythm.hot .i { background: rgba(242,196,24,.35); box-shadow: 0 0 20px #f2c418; }
.msn-rhythm .x { position: absolute; left: 0; right: 0; top: 50%; transform: translateY(-50%); text-align: center; font: 900 15px "Segoe UI", Arial; }
.msn-vf { position: fixed; inset: 0; z-index: 6; }
.msn-vf .fr { position: absolute; inset: 9% 12%; }
.msn-vf .fr i { position: absolute; width: 60px; height: 60px; border: 0 solid rgba(255,255,255,.9); }
.msn-vf .fr i:nth-child(1) { left: 0; top: 0; border-width: 4px 0 0 4px; } .msn-vf .fr i:nth-child(2) { right: 0; top: 0; border-width: 4px 4px 0 0; }
.msn-vf .fr i:nth-child(3) { left: 0; bottom: 0; border-width: 0 0 4px 4px; } .msn-vf .fr i:nth-child(4) { right: 0; bottom: 0; border-width: 0 4px 4px 0; }
.msn-vf .ctr { position: absolute; left: 50%; top: 50%; width: 36%; height: 44%; transform: translate(-50%, -50%); border: 1px dashed rgba(255,255,255,.4); }
.msn-vf .info { position: absolute; left: 12%; bottom: 10%; font: 700 15px "Segoe UI", Arial; }
.msn-vf .live { position: absolute; right: 12%; top: 10%; font: 900 30px "Segoe UI", Arial; }
.msn-vf .rec { position: absolute; left: 12%; top: 10%; font: 800 14px "Segoe UI", Arial; letter-spacing: 2px; }
.msn-vf .rec::before { content: ""; display: inline-block; width: 10px; height: 10px; margin-right: 8px; border-radius: 50%; background: #ff3b3b; animation: msnPulse .6s infinite alternate; }
.msn-vf .msg { position: absolute; left: 50%; bottom: 16%; transform: translateX(-50%); font: 900 22px "Segoe UI", Arial; color: #d8c4ff; }
.msn-vf.off .fr, .msn-vf.off .ctr, .msn-vf.off .live, .msn-vf.off .rec { display: none; }
.msn-vf.off .info { left: 50%; bottom: 200px; transform: translateX(-50%); background: rgba(0,0,0,.5); padding: 5px 12px; border-radius: 6px; }
@media (max-width: 1100px) { #msn-hud { width: 280px; } #msn-card { width: 330px; right: 12px; } #msn-list { width: 320px; } .msn-chug, .msn-kick { width: 360px; } #msn-big { font-size: 32px; } }
`;

const fmtT = s => { s = Math.max(0, Math.ceil(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
export const fmtTime = fmtT;
const dots = n => '●'.repeat(n) + '○'.repeat(3 - n);

export function createUI() {
  if (!document.getElementById('msn-style')) { const st = document.createElement('style'); st.id = 'msn-style'; st.textContent = CSS; document.head.appendChild(st); }
  const el = (tag, id, cls, html) => { const e = document.createElement(tag); if (id) e.id = id; e.className = 'msn ' + (cls || ''); if (html) e.innerHTML = html; (document.getElementById('stage') || document.body).appendChild(e); return e; };   // (#stage: turns with the game on a phone held upright, src/device.js)
  const set = (node, key, val, fn) => { if (node['_' + key] !== val) { node['_' + key] = val; fn(val); } };

  // ---------------------------------------------------------------- HUD
  const hud = el('div', 'msn-hud', 'msn-hidden', `
    <div class="top"><canvas width="52" height="52"></canvas><div class="lab"></div><div><div class="timer"></div><div class="tlab"></div></div></div>
    <div class="obj"></div><div class="sub"></div><div class="dist"></div>
    <div class="meter m1"><div class="ml"></div><div class="tr"><div class="fl"></div></div><div class="mt"></div></div>
    <div class="meter m2"><div class="ml"></div><div class="tr"><div class="fl"></div></div><div class="mt"></div></div>
    <div class="counter"></div>`);
  const H = {
    icon: hud.querySelector('canvas'), lab: hud.querySelector('.lab'), timer: hud.querySelector('.timer'), tlab: hud.querySelector('.tlab'),
    obj: hud.querySelector('.obj'), sub: hud.querySelector('.sub'), dist: hud.querySelector('.dist'),
    m: [hud.querySelector('.m1'), hud.querySelector('.m2')], counter: hud.querySelector('.counter'),
  };
  function meterSet(node, m) {
    set(node, 'show', !!m, v => node.classList.toggle('msn-hidden', !v));
    if (!m) return;
    set(node, 'l', m.label, v => { node.querySelector('.ml').textContent = v; });
    set(node, 'v', Math.round(m.v * 200), v => { node.querySelector('.fl').style.width = (v / 2) + '%'; });
    set(node, 'c', m.color, v => { node.querySelector('.fl').style.background = v; });
    set(node, 't', m.text || '', v => { node.querySelector('.mt').textContent = v; });
  }
  const hint = el('div', 'msn-hint', 'msn-hidden');
  const prompt = el('div', 'msn-prompt', 'msn-hidden', '<canvas width="56" height="56"></canvas><span></span>');
  const big = el('div', 'msn-big');
  const toastEl = el('div', 'msn-toast');
  const subEl = el('div', 'msn-sub');
  let bigT = 0, toastT = 0, subT = 0;

  // ---------------------------------------------------------------- card / result / list
  const card = el('div', 'msn-card', 'msn-hidden');
  const result = el('div', 'msn-result', 'msn-hidden');
  const list = el('div', 'msn-list', 'msn-hidden');
  let resultT = 0;

  // ---------------------------------------------------------------- widgets
  const W = {};
  W.chug = () => {
    const d = el('div', null, 'msn-w msn-chug', `<div class="t"><span class="r"></span><span class="s"></span></div>
      <div class="g"><div class="z"></div><div class="zp"></div><div class="n"></div></div>
      <div class="b you"><span>YOU</span><div class="tr"><div class="fl" style="background:#f2c418"></div></div></div>
      <div class="b davo"><span>DAVO</span><div class="tr"><div class="fl" style="background:#ff7b1a"></div></div></div>
      <div class="m"></div>`);
    const q = s => d.querySelector(s);
    let msgT = 0, lastMsg = '';
    return { node: d, set(p) {
      set(d, 'r', `${p.solo ? 'LAST DRINKS' : 'SCHOONER ' + p.round} · ${p.brand || ''}`, v => { q('.r').textContent = v; });
      set(d, 's', p.solo ? `${(p.clock ?? 0).toFixed(1)} s` : `YOU ${p.wins} – ${p.losses} DAVO`, v => { q('.s').textContent = v; });
      set(d, 'zw', p.zw, v => { const z = q('.z'); z.style.left = ((0.5 - v) * 100) + '%'; z.style.width = (v * 200) + '%'; });
      set(d, 'pw', p.pw, v => { const z = q('.zp'); z.style.left = ((0.5 - v) * 100) + '%'; z.style.width = (v * 200) + '%'; });
      q('.n').style.left = (p.cursor * 100).toFixed(1) + '%';
      set(d, 'lock', !!p.lock, v => q('.g').classList.toggle('lock', v));
      set(d, 'you', Math.round(p.you * 100), v => { q('.you .fl').style.width = v + '%'; });
      set(d, 'davo', Math.round(p.davo * 100), v => { q('.davo .fl').style.width = v + '%'; });
      set(d, 'solo', !!p.solo, v => q('.davo').classList.toggle('msn-hidden', v));
      if (p.msg && p.msg !== lastMsg) { lastMsg = p.msg; msgT = 0.9; q('.m').textContent = p.msg; }
      msgT -= 1 / 60; if (msgT <= 0 && lastMsg) { lastMsg = ''; q('.m').textContent = ''; }
    } };
  };
  W.kick = () => {
    const d = el('div', null, 'msn-w msn-kick', `<div class="t"><span class="a1"></span><span class="wind"></span></div>
      <div class="row"><span>AIM</span><div class="aim"><div class="c"></div><div class="a"></div></div></div>
      <div class="row"><span>POWER</span><div class="pw"><div class="sw"></div><div class="sh"></div><div class="fl"></div></div></div>
      <div class="m"></div>`);
    const q = s => d.querySelector(s);
    const NAMES = { goal: 'GOAL!', post: 'OFF THE POST', wide: 'WIDE', short: 'SHORT', under: 'UNDER THE BAR', behind: 'BEHIND', poster: 'HIT THE BEHIND POST' };
    return { node: d, set(p) {
      set(d, 'a1', `KICK ${p.attempt}/${p.of} · ${Math.round(p.dist || 0)} m`, v => { q('.a1').textContent = v; });
      const wl = p.windLat || 0, wa = p.windAlong || 0;
      const wtxt = (p.wind || 0) < 0.3 ? 'WIND: calm' : `WIND ${wl < -0.2 ? '← ' : wl > 0.2 ? '→ ' : ''}${Math.abs(wl).toFixed(1)} m/s${Math.abs(wa) > 0.5 ? (wa > 0 ? ' · behind you' : ' · in your face') : ''}`;
      set(d, 'w', wtxt, v => { q('.wind').textContent = v; });
      q('.aim .a').style.left = (50 + (p.aim || 0) * 50).toFixed(1) + '%';
      set(d, 'sh', p.shank, v => { q('.pw .sh').style.width = ((1 - v) * 100) + '%'; q('.pw .sw').style.left = '50%'; q('.pw .sw').style.width = ((v - 0.5) * 100) + '%'; });
      q('.pw .fl').style.width = ((p.power || 0) * 100).toFixed(1) + '%';
      set(d, 'm', p.state === 'watch' || p.state === 'flight' ? (p.state === 'watch' ? NAMES[p.msg] || '' : '') : p.state === 'charge' ? 'release in the green…' : '', v => { q('.m').textContent = v; });
    } };
  };
  W.swoop = () => {
    const d = el('div', null, 'msn-ring msn-hidden', '<div class="o"></div><div class="i"></div><div class="x"></div>');
    return { node: d, set(p) {
      const on = p.t >= 0;
      set(d, 'on', on, v => d.classList.toggle('msn-hidden', !v));
      if (!on) return;
      d.querySelector('.o').style.transform = `scale(${(2.6 - p.t * 1.6).toFixed(3)})`;
      set(d, 'x', p.text || '', v => { d.querySelector('.x').textContent = v; });
    } };
  };
  W.rhythm = p0 => {
    const d = el('div', null, 'msn-w msn-rhythm msn-hidden', `<div class="o"></div><div class="i"></div><div class="x">${p0.label || ''}</div>`);
    return { node: d, set(p) {
      const on = p.t >= 0;
      set(d, 'on', on, v => d.classList.toggle('msn-hidden', !v));
      if (!on) return;
      // beat mode: the ring closes onto the centre every beat (t = phase, 0/1 = on the beat)
      const k = p.beat ? (p.t < 0.5 ? p.t * 2 : (p.t - 0.5) * 2) : p.t;
      const sc = p.beat ? 1 + (p.t < 0.5 ? p.t : 1 - p.t) * 1.8 : 2.4 - k * 1.4;
      d.querySelector('.o').style.transform = `scale(${sc.toFixed(3)})`;
      set(d, 'hot', !!p.hot, v => d.classList.toggle('hot', v));
      set(d, 'x', p.text || p0.label || '', v => { d.querySelector('.x').textContent = v; });
    } };
  };
  W.viewfinder = () => {
    const d = el('div', null, 'msn-vf off', `<div class="fr"><i></i><i></i><i></i><i></i></div><div class="ctr"></div>
      <div class="rec">JACARANDA SNAPS</div><div class="live"></div><div class="info"></div><div class="msg"></div>`);
    const q = s => d.querySelector(s);
    let msgT = 0, last = '';
    return { node: d, set(p) {
      set(d, 'on', !!p.on, v => d.classList.toggle('off', !v));
      set(d, 'info', p.on ? `${p.count}/${p.need} postable · F / SPACE snap · X lower camera` : 'F — raise the camera', v => { q('.info').textContent = v; });
      set(d, 'live', p.on ? String(p.live) : '', v => { const n = q('.live'); n.textContent = v; n.style.color = +v >= 55 ? '#9fe38b' : +v >= 30 ? '#ffe27a' : '#ff8a7a'; });
      if (p.msg && p.msg !== last) { last = p.msg; msgT = 2.2; q('.msg').textContent = p.msg; }
      msgT -= 1 / 60; if (msgT <= 0) q('.msg').textContent = '';
    } };
  };

  function widget(kind, params = {}) {
    const f = W[kind];
    if (!f) return { set() {}, remove() {} };
    const w = f(params);
    return { set(p) { w.set(p); return this; }, remove() { w.node.remove(); } };
  }

  // ---------------------------------------------------------------- API
  let hintText = '';
  const api = {
    widget,
    /** Draw the HUD for a running mission. info: {title, icon, color, dist, dir, wpLabel} */
    hud(h, info) {
      set(hud, 'show', true, () => hud.classList.remove('msn-hidden'));
      set(hud, 'icon', info.icon + info.color, () => { const g = H.icon.getContext('2d'); g.clearRect(0, 0, 52, 52); g.drawImage(iconCanvas(info.icon, info.color, 52), 0, 0); });
      set(H.lab, 't', 'MISSION · ' + info.title.toUpperCase(), v => { H.lab.textContent = v; });
      const tm = h.timer;
      set(H.timer, 't', tm ? fmtT(tm.left) : '', v => { H.timer.textContent = v; });
      set(H.timer, 'w', !!(tm && tm.left < 15), v => H.timer.classList.toggle('warn', v));
      set(H.tlab, 't', tm ? tm.label : '', v => { H.tlab.textContent = v; });
      set(H.obj, 't', h.objective, v => { H.obj.textContent = v; });
      set(H.sub, 't', h.sub, v => { H.sub.textContent = v; H.sub.classList.toggle('msn-hidden', !v); });
      const dtxt = info.dist !== null && info.dist !== undefined ? `${Math.round(info.dist)} m ${info.dir}${info.wpLabel ? ' · ' + info.wpLabel : ''}` : '';
      set(H.dist, 't', dtxt, v => { H.dist.textContent = v; H.dist.classList.toggle('msn-hidden', !v); });
      meterSet(H.m[0], h.meter); meterSet(H.m[1], h.meter2);
      const c = h.counter;
      set(H.counter, 't', c ? (c.of ? `${c.label} ${c.n} / ${c.of}` : `${c.label} ${c.n || ''}`.trim()) : '', v => { H.counter.textContent = v; H.counter.classList.toggle('msn-hidden', !v); });
      api.hint(h.hint);
    },
    hideHud() { set(hud, 'show', false, () => hud.classList.add('msn-hidden')); api.hint(''); },
    hint(text) { if (text !== hintText) { hintText = text || ''; hint.textContent = hintText; hint.classList.toggle('msn-hidden', !hintText); } },
    prompt(text, icon, color) {
      set(prompt, 't', text ? text + icon + color : '', () => {
        prompt.classList.toggle('msn-hidden', !text);
        if (!text) return;
        prompt.querySelector('span').innerHTML = text;
        const g = prompt.querySelector('canvas').getContext('2d'); g.clearRect(0, 0, 56, 56); if (icon) g.drawImage(iconCanvas(icon, color, 56), 0, 0);
      });
    },
    big(text, secs = 1.4, color = '#f2c418') { big.textContent = text; big.style.color = color; big.classList.add('on'); bigT = secs; },
    toast(text, secs = 2.2) { toastEl.textContent = text; toastEl.style.opacity = 1; toastT = secs; },
    subtitle(text, secs = 3.2) { subEl.textContent = text; subT = secs; },
    /** Mission card. d: {def, status, rec, range, where} or null to hide */
    card(d) {
      if (!d) { card.classList.add('msn-hidden'); card._id = null; return; }
      const key = d.def.id + d.status.state + Math.ceil(d.status.left || 0);
      if (card._key === key && !card.classList.contains('msn-hidden')) return;
      card._key = key; card._id = d.def.id;
      const s = d.status, r = d.rec, def = d.def;
      card.innerHTML = `<div class="hd"><canvas width="116" height="116"></canvas><div>
          <div class="kick">MISSION · <span class="dots">${dots(def.difficulty)}</span> · ~${def.est || '3 min'}</div>
          <h3>${def.title}</h3><div class="where">${def.giver.name} · ${d.where}</div></div></div>
        <div class="blurb">${def.blurb}</div>
        <div class="pay">$${d.range[0]}–$${d.range[1]}<span>base + speed + style bonuses</span></div>
        <div class="best">${r.plays ? `Best $${r.best} · played ${r.plays} · won ${r.wins}` : 'Never attempted'}</div>
        ${s.state === 'ready' ? '<div class="keys"><span><kbd>E</kbd> Accept</span><span><kbd>X</kbd> Not now</span></div>'
          : s.state === 'cooldown' ? `<div class="cd">${def.giver.name} needs a breather. Back in ${fmtT(s.left)}.</div><div class="keys"><span><kbd>X</kbd> Close</span></div>`
          : `<div class="cd">${s.state === 'busy' ? 'Finish your current mission first.' : 'Not available: ' + s.reason}</div><div class="keys"><span><kbd>X</kbd> Close</span></div>`}`;
      card.querySelector('canvas').getContext('2d').drawImage(iconCanvas(def.icon, def.color, 116), 0, 0);
      card.classList.remove('msn-hidden');
    },
    get cardOpen() { return !card.classList.contains('msn-hidden'); },
    get cardId() { return card._id; },
    /** Result screen: res from MissionSystem ('end' event) or null to hide. */
    result(res, extra = {}) {
      if (!res) { result.classList.add('msn-hidden'); resultT = 0; return; }
      result.className = 'msn' + (res.ok ? '' : ' fail');
      const notes = (res.notes || []).filter(Boolean);
      const stats = Object.values(res.stats || {}).filter(Boolean);
      result.innerHTML = res.ok ? `
        <div class="banner">MISSION PASSED</div>${res.headline ? `<div class="head">${res.headline}</div>` : ''}
        <div class="ttl">${res.title} · ${fmtT(res.time)}</div>
        <table><tr><td>Base pay</td><td>$${res.base}</td></tr><tr><td>Speed bonus</td><td>$${res.speedBonus}</td></tr><tr><td>Style bonus</td><td>$${res.styleBonus}</td></tr>
        <tr class="tot"><td>TOTAL</td><td>+$${res.total}</td></tr></table>
        ${notes.length || stats.length ? `<ul>${[...stats, ...notes].map(n => `<li>${n}</li>`).join('')}</ul>` : ''}
        ${res.first ? '<div class="badge">FIRST WIN</div> ' : res.best ? '<div class="badge">NEW BEST</div>' : ''}
        <div class="keys"><kbd>E</kbd> / <kbd>Enter</kbd> continue</div>`
        : `<div class="banner">MISSION FAILED</div><div class="ttl">${res.title}</div><div class="reason">${res.reason}</div>
        <div class="keys">Have another crack from the marker · <kbd>E</kbd> continue</div>`;
      result.classList.remove('msn-hidden');
      resultT = extra.secs ?? (res.ok ? 11 : 7);
    },
    get resultOpen() { return !result.classList.contains('msn-hidden'); },
    /** Mission list (big map side panel / J journal). rows: [{key, def, status, rec, where, range, gps}] */
    list(rows, info) {
      if (!rows) { list.classList.add('msn-hidden'); return; }
      list.classList.remove('msn-hidden');
      const key = JSON.stringify(rows.map(r => [r.def.id, r.status.state, Math.ceil(r.status.left || 0), r.rec.best, r.gps])) + JSON.stringify(info);
      if (list._key === key) return;
      list._key = key;
      list.innerHTML = `<h3>MISSIONS <span>$${info.earned} earned · ${info.done}/${rows.length} done</span></h3>` +
        rows.map((r, i) => `<div class="row${r.gps ? ' gps' : ''}" data-id="${r.def.id}"><div class="k">${r.key}</div><canvas width="72" height="72"></canvas>
          <div class="mid"><div class="t">${r.def.title}</div><div class="p">${r.def.giver.name} · ${r.where}</div></div>
          <div class="r"><div class="st ${r.status.state}">${r.status.state === 'ready' ? (r.rec.wins ? `✓ best $${r.rec.best}` : 'NEW') : r.status.state === 'cooldown' ? 'back in ' + fmtT(r.status.left) : r.status.state === 'active' ? 'ACTIVE' : r.status.state === 'busy' ? (r.rec.wins ? `✓ $${r.rec.best}` : '·') : 'locked'}</div>
          <div>${dots(r.def.difficulty)} · $${r.range[0]}–${r.range[1]}</div></div></div>`).join('') +
        `<div class="stats">${info.stats || ''}</div><div class="foot">${info.foot || ''}</div>`;
      list.querySelectorAll('.row').forEach((row, i) => {
        const r = rows[i];
        row.querySelector('canvas').getContext('2d').drawImage(iconCanvas(r.def.icon, r.def.color, 72, r.status.state === 'locked'), 0, 0);
        row.onclick = () => info.onPick && info.onPick(r.def.id);
      });
    },
    get listOpen() { return !list.classList.contains('msn-hidden'); },
    update(dt) {
      if (bigT > 0) { bigT -= dt; if (bigT <= 0) big.classList.remove('on'); }
      if (toastT > 0) { toastT -= dt; if (toastT <= 0) toastEl.style.opacity = 0; }
      if (subT > 0) { subT -= dt; if (subT <= 0) subEl.textContent = ''; }
      if (resultT > 0) { resultT -= dt; if (resultT <= 0) api.result(null); }
    },
    dispose() { for (const n of [hud, hint, prompt, big, toastEl, subEl, card, result, list]) n.remove(); },
  };
  return api;
}
