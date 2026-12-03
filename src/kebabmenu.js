// The kebab shop's order menu (2026-10-26, the owner: "the full kebab shop experience, don't miss a thing"). The menu is
// the real kebab shop's board on Albert Street (Google Maps photos, Nov 2024): Chicken, Lamb, Mix, Falafel, Snack Pack,
// Chips; Regular / Small, a meal (chips and a can) on top; extras $1 each; up to 2 sauces free. A chicken kebab is $17.
// Keys while it's open (it takes them first, so you don't walk off): 1-6 the item, S size, M meal, Q W R T Y U I O the
// sauces (2 at most), Z X C V B the extras, Enter pay, Esc / Backspace cancel. Taps and clicks work too.
export const KEBAB_ITEMS = Object.freeze([
  { id: 'chicken', name: 'Chicken kebab', short: 'Chicken', key: '1', price: { reg: 17, small: 14 }, meal: true, food: 'kebab' },
  { id: 'lamb', name: 'Lamb kebab', short: 'Lamb', key: '2', price: { reg: 17, small: 14 }, meal: true, food: 'kebab' },
  { id: 'mix', name: 'Mixed kebab (lamb & chicken)', short: 'Mix', key: '3', price: { reg: 18, small: 15 }, meal: true, food: 'kebab' },
  { id: 'falafel', name: 'Falafel wrap', short: 'Falafel', key: '4', price: { reg: 15, small: 12 }, meal: true, food: 'kebab' },
  { id: 'pack', name: 'Snack pack (HSP)', short: 'Snack pack', key: '5', price: { reg: 19, small: 15 }, meal: false, food: 'kebab' },
  { id: 'chips', name: 'Chips', short: 'Chips', key: '6', price: { reg: 8, small: 6 }, meal: false, food: 'chips' },
]);
export const KEBAB_SAUCES = Object.freeze([
  { id: 'garlic', name: 'Garlic', key: 'Q' }, { id: 'chilli', name: 'Hot chilli', key: 'W' }, { id: 'bbq', name: 'BBQ', key: 'R' },
  { id: 'sweetchilli', name: 'Sweet chilli', key: 'T' }, { id: 'tomato', name: 'Tomato', key: 'Y' }, { id: 'yoghurt', name: 'Yoghurt', key: 'U' },
  { id: 'tahini', name: 'Tahini', key: 'I' }, { id: 'hommus', name: 'Hommus', key: 'O' },
]);
export const KEBAB_EXTRAS = Object.freeze([
  { id: 'cheese', name: 'Cheese', key: 'Z' }, { id: 'jalapeno', name: 'Jalapeños', key: 'X' }, { id: 'olives', name: 'Olives', key: 'C' },
  { id: 'pickles', name: 'Pickles', key: 'V' }, { id: 'onion', name: 'Onion', key: 'B' },
]);
// drinks from the fridge by the door (on top of a meal's can): 7 8 9 0
export const KEBAB_DRINKS = Object.freeze([
  { id: 'cola', name: 'Cola', key: '7', price: 4 }, { id: 'squash', name: 'Lemon squash', key: '8', price: 4 },
  { id: 'ayran', name: 'Ayran', key: '9', price: 4, sub: 'yoghurt drink' }, { id: 'water', name: 'Water', key: '0', price: 3 },
]);
export const MEAL_PRICE = 5, EXTRA_PRICE = 1, MAX_SAUCES = 2;

/** an order's price and its label */
export function priceOf(o) {
  const it = KEBAB_ITEMS.find(i => i.id === o.item); if (!it) return 0;
  return it.price[o.size === 'small' ? 'small' : 'reg'] + (o.meal && it.meal ? MEAL_PRICE : 0) + (o.extras?.length || 0) * EXTRA_PRICE
    + (o.drinks || []).reduce((t, id) => t + (KEBAB_DRINKS.find(d => d.id === id)?.price || 0), 0);
}
export function labelOf(o) {
  const it = KEBAB_ITEMS.find(i => i.id === o.item); if (!it) return '';
  const bits = [`${o.size === 'small' ? 'Small' : 'Regular'} ${it.name.toLowerCase()}`];
  if (o.meal && it.meal) bits.push('meal');
  const sauces = (o.sauces || []).map(id => KEBAB_SAUCES.find(s => s.id === id)?.name).filter(Boolean);
  if (sauces.length) bits.push(sauces.join(' & ').toLowerCase());
  const ex = (o.extras || []).map(id => KEBAB_EXTRAS.find(s => s.id === id)?.name).filter(Boolean);
  if (ex.length) bits.push('+ ' + ex.join(', ').toLowerCase());
  const dr = (o.drinks || []).map(id => KEBAB_DRINKS.find(d => d.id === id)?.name).filter(Boolean);
  if (dr.length) bits.push('and a ' + dr.join(' and a ').toLowerCase());
  return bits.join(', ');
}

const CSS = `
#kbMenu{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;z-index:60;pointer-events:none;font-family:Arial,Helvetica,sans-serif}
#kbMenu[hidden]{display:none}
#kbMenu .p{pointer-events:auto;width:min(860px,96vw);max-height:94vh;overflow:auto;background:#b8141c;border:6px solid #ffd21f;border-radius:10px;box-shadow:0 10px 40px rgba(0,0,0,.55);color:#fff}
#kbMenu .hd{background:#16120f;padding:6px 14px;display:flex;justify-content:space-between;align-items:center}
#kbMenu .hd b{font:italic 900 30px "Arial Black",Arial,sans-serif;color:#ffd21f;text-shadow:2px 2px 0 #b8141c}
#kbMenu .hd span{font-size:13px;color:#ffe9a8}
#kbMenu .sec{padding:4px 14px 2px}#kbMenu h4{margin:4px 0;font-size:14px;letter-spacing:.06em;color:#ffd21f}
#kbMenu .row{display:flex;flex-wrap:wrap;gap:6px}
#kbMenu button{font:700 14px Arial,sans-serif;border:0;border-radius:6px;padding:6px 9px;background:#fff;color:#7a0d12;cursor:pointer;min-width:64px;text-align:left}
#kbMenu button small{display:block;font-weight:400;color:#7a5a00;font-size:12px}
#kbMenu button.on{background:#ffd21f;color:#3a0a0a;box-shadow:inset 0 0 0 3px #3a0a0a}
#kbMenu button.dim{opacity:.45}
#kbMenu kbd{display:inline-block;background:#3a0a0a;color:#ffd21f;border-radius:3px;padding:0 5px;margin-right:6px;font-size:12px}
#kbMenu .ft{display:flex;justify-content:space-between;align-items:center;padding:8px 14px;background:#7a0d12;margin-top:6px;position:sticky;bottom:0}
#kbMenu .ft .t{font:900 24px "Arial Black",Arial,sans-serif;color:#ffd21f}
#kbMenu .ft .l{font-size:13px;color:#ffe9a8;max-width:60%}
#kbMenu .pay{background:#ffd21f;color:#3a0a0a;font-size:17px;min-width:150px;text-align:center}
#kbMenu .pay.no{background:#777;color:#ddd}
#kbMenu .steal{background:#16120f;color:#ffd21f}#kbMenu .steal small{color:#ff9a9a}
`;

/** ctx: { money() -> $, onConfirm(order), onCancel(), host } -> { open(), close(), get isOpen } */
export function createKebabMenu(ctx = {}) {
  if (typeof document === 'undefined') return { open() {}, close() {}, isOpen: false };
  let el = null, open = false;
  const o = { item: 'chicken', size: 'reg', meal: false, sauces: ['garlic'], extras: [], drinks: [] };
  function mk() {
    if (el) return el;
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    el = document.createElement('div'); el.id = 'kbMenu'; el.hidden = true;
    (ctx.host || document.body).appendChild(el);
    el.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      const a = b.dataset.a, v = b.dataset.v;
      act(a, v); e.stopPropagation();
    });
    return el;
  }
  function act(a, v) {
    const it = KEBAB_ITEMS.find(i => i.id === o.item);
    if (a === 'item') { o.item = v; if (!KEBAB_ITEMS.find(i => i.id === v).meal) o.meal = false; }
    else if (a === 'size') o.size = o.size === 'small' ? 'reg' : 'small';
    else if (a === 'meal') { if (it.meal) o.meal = !o.meal; }
    else if (a === 'sauce') { const i = o.sauces.indexOf(v); if (i >= 0) o.sauces.splice(i, 1); else if (o.sauces.length < MAX_SAUCES) o.sauces.push(v); else { o.sauces.shift(); o.sauces.push(v); } }
    else if (a === 'extra') { const i = o.extras.indexOf(v); if (i >= 0) o.extras.splice(i, 1); else o.extras.push(v); }
    else if (a === 'drink') { const i = o.drinks.indexOf(v); if (i >= 0) o.drinks.splice(i, 1); else o.drinks.push(v); }
    else if (a === 'pay') { const t = priceOf(o); if ((ctx.money?.() ?? 0) < t) { flash(); return; } close(); ctx.onConfirm?.({ ...o, sauces: [...o.sauces], extras: [...o.extras], drinks: [...o.drinks], total: t, label: labelOf(o) }); return; }
    else if (a === 'steal') { close(); ctx.onSteal?.({ ...o, sauces: [...o.sauces], extras: [...o.extras], drinks: [...o.drinks], total: priceOf(o), label: labelOf(o) }); return; }
    else if (a === 'cancel') { close(); ctx.onCancel?.(); return; }
    draw();
  }
  let flashT = 0;
  function flash() { flashT = 6; draw(); }
  function draw() {
    const it = KEBAB_ITEMS.find(i => i.id === o.item), t = priceOf(o), money = ctx.money?.() ?? 0, broke = money < t;
    const btn = (a, v, on, label, sub, key, dim) => `<button data-a="${a}" data-v="${v || ''}" class="${on ? 'on' : ''}${dim ? ' dim' : ''}"><kbd>${key}</kbd>${label}${sub ? `<small>${sub}</small>` : ''}</button>`;
    el.innerHTML = `<div class="p"><div class="hd"><b>Kebabulous</b><span>You have $${money.toFixed(0)} &nbsp;·&nbsp; Esc to leave</span></div>
      <div class="sec"><h4>WHAT'LL IT BE?</h4><div class="row">${KEBAB_ITEMS.map(i => btn('item', i.id, i.id === o.item, i.short, `$${i.price.reg} · small $${i.price.small}`, i.key)).join('')}</div></div>
      <div class="sec"><h4>SIZE &amp; MEAL</h4><div class="row">${btn('size', '', o.size !== 'small', 'Regular', '', 'S')}${btn('size', '', o.size === 'small', 'Small', '', 'S')}${btn('meal', '', o.meal && it.meal, 'Make it a meal', `+ chips & a can, $${MEAL_PRICE}`, 'M', !it.meal)}</div></div>
      <div class="sec"><h4>SAUCES (2 FREE)</h4><div class="row">${KEBAB_SAUCES.map(s => btn('sauce', s.id, o.sauces.includes(s.id), s.name, '', s.key)).join('')}</div></div>
      <div class="sec"><h4>EXTRAS ($${EXTRA_PRICE} EACH)</h4><div class="row">${KEBAB_EXTRAS.map(s => btn('extra', s.id, o.extras.includes(s.id), s.name, '', s.key)).join('')}</div></div>
      <div class="sec"><h4>DRINKS (FROM THE FRIDGE)</h4><div class="row">${KEBAB_DRINKS.map(s => btn('drink', s.id, o.drinks.includes(s.id), s.name, `${s.sub ? s.sub + ' · ' : ''}$${s.price}`, s.key)).join('')}</div></div>
      <div class="ft"><div><div class="t">$${t}</div><div class="l">${labelOf(o)}</div></div>
        <div class="row">${btn('cancel', '', false, 'Not now', '', 'Esc')}${ctx.onSteal ? `<button data-a="steal" class="steal"><kbd>L</kbd>Grab it &amp; run<small>steal it: ★★ and he'll chase you</small></button>` : ''}<button data-a="pay" class="pay${broke ? ' no' : ''}"><kbd>Enter</kbd>${broke ? (flashT > 0 ? 'Not enough cash' : `Short $${(t - money).toFixed(0)}`) : `Pay $${t}`}</button></div></div></div>`;
    if (flashT > 0) flashT--;
  }
  const KEYS = {};
  for (const i of KEBAB_ITEMS) KEYS['Digit' + i.key] = ['item', i.id];
  for (const s of KEBAB_SAUCES) KEYS['Key' + s.key] = ['sauce', s.id];
  for (const s of KEBAB_EXTRAS) KEYS['Key' + s.key] = ['extra', s.id];
  for (const s of KEBAB_DRINKS) KEYS['Digit' + s.key] = ['drink', s.id];
  Object.assign(KEYS, { KeyS: ['size'], KeyM: ['meal'], Enter: ['pay'], NumpadEnter: ['pay'], Escape: ['cancel'], Backspace: ['cancel'], KeyL: ['steal'] });
  const onKey = e => {
    if (!open) return;
    e.preventDefault(); e.stopImmediatePropagation();               // (nothing else hears a key while the menu is up)
    if (e.type !== 'keydown' || e.repeat) return;
    const k = KEYS[e.code]; if (k) act(k[0], k[1]);
  };
  addEventListener('keydown', onKey, true); addEventListener('keyup', onKey, true);
  function close() { open = false; if (el) el.hidden = true; }
  return {
    open(prefs) { mk(); o.drinks = []; if (prefs) Object.assign(o, prefs); open = true; el.hidden = false; draw(); },
    close, act,
    get isOpen() { return open; },
    get order() { return { ...o, total: priceOf(o), label: labelOf(o) }; },
  };
}
