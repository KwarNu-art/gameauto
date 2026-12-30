(function MytelSheepAutoPlay() {
  'use strict';

  if (window.__MYTEL_SHEEP_PANEL_RUNNING) return;
  window.__MYTEL_SHEEP_PANEL_RUNNING = true;

  var log = function() { try { console.log.apply(console, ['[MytelSheep]'].concat([].slice.call(arguments))); } catch (_) {} };
  var warn = log;

  var controller = null;
  var patched = false;
  var running = false;
  var timer = 0;
  var moveCount = 0;
  // REAL-PLAY panel (like the Kitty Fall panel): the game is
  // never patched - the solver reads the whole deal (covered
  // tiles included), plans a winning order, and plays it
  // through the game's own touch handlers at a human pace, so
  // a finished level really counts as played by a person.
  var winFired = false;
  var postSince = 0;
  var postPrizeDone = false;
  var postBackDone = false;
  // v14 advance driver state (post-level -> next board).
  var advFromLevel = 0;
  var advSince = 0;
  var advPrizeDone = false;
  var advBackDone = false;
  var advContinueAt = 0;
  var advContinueTried = false;
  var advHomeEntries = 0;
  var playEmptyTicks = 0;
  var lastEnterCall = 0;
  var lastLevel = 0;
  var STOP_LEVEL = 7;
  var idleTries = 0;
  var discoverTimer = 0;

  // Item rule (user spec, 2026-11-04, extended 2026-11-22):
  // items are used AUTOMATICALLY when they are what makes the
  // board winnable - no ask gate. Order at every decision:
  // (1) honest winning plan - plays free; (2) cheapest Remove
  // plan (on big boards each segment is chosen to leave the
  // cleanest tray); (3) no winning plan even with 3 Removes ->
  // Shuffle at once and re-think from the new deal (capped
  // per level; his 2026-11-22 rule - the old Monte Carlo gate
  // almost never passed, so the shuffle was never used);
  // (4) shuffles gone: best-effort line that clears the most -
  // free; (5) still stuck: Undo (REDO) walkback - take the
  // last few taps back and replan from the earlier state. If
  // nothing is left, the panel does NOT exit the level by
  // itself - it stops in place with "နည်းလမ်း မရှိပါ". Paid
  // buy popups are never confirmed; an item is only spent
  // when its on-screen count is >= 1.
  var itemLevel = 0;
  var exitStep = 0;
  var exitSince = 0;

  function walkAll(node, fn) {
    if (!node) return;
    var components = node._components || node.components;
    if (components) {
      for (var i = 0; i < components.length; i++) {
        if (components[i]) fn(components[i]);
      }
    }
    var children = node.children;
    if (children) {
      for (var j = 0; j < children.length; j++) walkAll(children[j], fn);
    }
  }

  function getTileComponent(node) {
    var components = node && (node._components || node.components);
    if (!components) return null;
    for (var i = 0; i < components.length; i++) {
      var c = components[i];
      if (c && typeof c.get_sprite_index === 'function' &&
          typeof c.clone_block === 'function' && typeof c.can_touch === 'function') return c;
    }
    return null;
  }

  function findController() {
    if (!window.cc || !cc.director || !cc.director.getScene) return null;
    var scene = cc.director.getScene();
    if (!scene) return null;
    var found = null;
    walkAll(scene, function(c) {
      if (!found && c && c.layer_1_action && c.layer_3_action &&
          typeof c.to_3_from_1 === 'function' &&
          typeof c.get_layer_3_size === 'function' &&
          typeof c.click_random === 'function') found = c;
    });
    return found;
  }

  function attachController(c) {
    // REAL-PLAY mode: the game is NOT patched. Moves are planned from
    // the tiles' real sprite indices and played through the game's
    // own touch handlers, so a finished level really counts as passed.
    var layer = c.layer_1_action;
    var blocks = layer && layer.node && layer.node.children;
    var sample = null;
    if (blocks) {
      for (var i = 0; i < blocks.length && !sample; i++) {
        if (blocks[i] && blocks[i].active) sample = getTileComponent(blocks[i]);
      }
    }
    if (!sample) return false;
    controller = c;
    patched = true;
    log('REAL-PLAY MODE: planning real matching triples, no patch.');
    return true;
  }

  const panel = document.createElement('div');
  panel.id = 'mytel-sheep-auto-player';
  panel.style.cssText = [
    'position:fixed', 'z-index:2147483647', 'top:12px', 'right:12px',
    'width:auto', 'max-width:220px', 'padding:10px', 'box-sizing:border-box',
    'background:#101827', 'color:#fff', 'border:1px solid #e53935',
    'border-radius:12px', 'box-shadow:0 4px 18px #0008',
    'font:14px/1.4 system-ui,sans-serif', 'pointer-events:auto',
    'touch-action:none', 'user-select:none', '-webkit-user-select:none'
  ].join(';');
  const title = document.createElement('div');
  title.textContent = 'Mytel Sheep Auto Play';
  title.style.cssText = 'font-weight:700;margin-bottom:8px;text-align:center;white-space:nowrap';
  const status = document.createElement('div');
  status.textContent = 'Auto Play Stop';
  status.style.cssText = 'font-size:12px;margin-bottom:8px;opacity:.9;text-align:center';
  // v16 diagnostics: the prop counts AS THE PANEL READS THEM,
  // always visible - if Shuffle never fires, this line shows
  // whether the game is reporting stock 0 (his 2026-11-22
  // report: "no method found, still no Shuffle").
  const counts = document.createElement('div');
  counts.textContent = 'Remove ? · Shuffle ? · Undo ?';
  counts.style.cssText = 'font-size:11px;margin-bottom:8px;opacity:.75;text-align:center;white-space:nowrap';
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;justify-content:center';
  const toggle = document.createElement('div');
  toggle.setAttribute('role', 'tablist');
  toggle.style.cssText = 'display:flex;width:100%;min-width:176px;padding:4px;box-sizing:border-box;border-radius:10px;background:#2C2C32;border:1px solid #3A3A42;cursor:pointer;-webkit-tap-highlight-color:transparent';
  const makeSeg = (key, label) => {
    const seg = document.createElement('div');
    seg.setAttribute('role', 'tab');
    seg.setAttribute('data-seg', key);
    seg.textContent = label;
    seg.style.cssText = 'flex:1;text-align:center;padding:8px 10px;box-sizing:border-box;border-radius:10px;font-size:12px;line-height:16px;color:#fff;border:1px solid transparent;white-space:nowrap;transition:background .15s,border-color .15s';
    return seg;
  };
  const segPlay = makeSeg('play', 'Auto Play');
  const segStop = makeSeg('stop', 'Stop');
  toggle.append(segPlay, segStop);
  // v28: CHECK button (his ask 2026-11-24) - a second row with
  // one full-width segment. Checking only ANALYSES the board
  // and reports the win chance; it never plays a tile.
  const row2 = document.createElement('div');
  row2.style.cssText = 'display:flex;justify-content:center;margin-top:6px';
  const toggle2 = document.createElement('div');
  toggle2.setAttribute('role', 'tablist');
  toggle2.style.cssText = 'display:flex;width:100%;min-width:176px;padding:4px;box-sizing:border-box;border-radius:10px;background:#2C2C32;border:1px solid #3A3A42;cursor:pointer;-webkit-tap-highlight-color:transparent';
  const segCheck = makeSeg('check', '🔍 စီစစ်');
  toggle2.append(segCheck);
  row2.append(toggle2);
  const paintSeg = (seg, active) => {
    seg.setAttribute('aria-selected', active ? 'true' : 'false');
    seg.style.background = active ? '#3A3A42' : 'transparent';
    seg.style.borderColor = active ? '#4A4A54' : 'transparent';
    seg.style.fontWeight = active ? '700' : '400';
  };
  const setUI = on => {
    paintSeg(segPlay, on);
    paintSeg(segStop, !on);
    status.textContent = on ? 'Auto Playing' : 'Auto Play Stop';
  };
  setUI(false);
  row.append(toggle);
  panel.append(title, status, counts, row, row2);

  (document.body || document.documentElement).appendChild(panel);

  const POS_KEY = '__mytelSheepPanelPos';
  const placePanel = (x, y) => {
    const r = panel.getBoundingClientRect();
    const nx = Math.max(0, Math.min(x, window.innerWidth - r.width));
    const ny = Math.max(0, Math.min(y, window.innerHeight - r.height));
    panel.style.left = nx + 'px';
    panel.style.top = ny + 'px';
    panel.style.right = 'auto';
  };
  try {
    const saved = JSON.parse(localStorage.getItem(POS_KEY) || 'null');
    if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') placePanel(saved.x, saved.y);
  } catch (_) {}
  let drag = null;
  let justDragged = false;
  panel.addEventListener('pointerdown', e => {
    const r = panel.getBoundingClientRect();
    drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, moved: false };
  });
  panel.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.sx;
    const dy = e.clientY - drag.sy;
    if (!drag.moved) {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      drag.moved = true;
      try { panel.setPointerCapture(e.pointerId); } catch (_) {}
    }
    placePanel(drag.ox + dx, drag.oy + dy);
    e.preventDefault();
  });
  const endDrag = e => {
    if (!drag || e.pointerId !== drag.id) return;
    if (drag.moved) {
      justDragged = true;
      setTimeout(() => { justDragged = false; }, 80);
      try {
        const r = panel.getBoundingClientRect();
        localStorage.setItem(POS_KEY, JSON.stringify({ x: r.left, y: r.top }));
      } catch (_) {}
    }
    drag = null;
  };
  panel.addEventListener('pointerup', endDrag);
  panel.addEventListener('pointercancel', endDrag);
  panel.addEventListener('click', e => {
    if (justDragged) { e.stopPropagation(); e.preventDefault(); }
  }, true);
  window.addEventListener('resize', () => {
    if (!panel.style.left) return;
    const r = panel.getBoundingClientRect();
    placePanel(r.left, r.top);
  });

  var setStatus = function(t) { try { status.textContent = t; } catch (_) {} };

  // v16: keep the counts line fresh (throttled to ~1.5 s).
  var lastCountsAt = 0;
  function refreshCounts() {
    var now = Date.now();
    if (now - lastCountsAt < 1500) return;
    lastCountsAt = now;
    try {
      var f = function(v) { return v < 0 ? '?' : String(v); };
      counts.textContent = 'Remove ' + f(readRemoveCount()) +
        ' · Shuffle ' + f(readRandomCount()) +
        ' · Undo ' + f(readRedoCount());
    } catch (_) {}
  }

  function tileIndex(block) {
    try {
      var v = block.get_sprite_index();
      return (v === undefined || v === null) ? -1 : v;
    } catch (_) { return -1; }
  }

  // ---------------------------------------------------------------
  // WINNING MODEL (studied from the sheepblock.com game code):
  // Layer1Action.start_game deals the level's fixed positions in
  // consecutive triples along the config list order, then calls
  // random_blocks() (pairwise sprite swaps) - so the multiset is
  // always whole triples, but the dealt order is NOT guaranteed
  // winnable. A tile is covered iff a LATER sibling's shrunken
  // bounding box overlaps it (Layer1Action.refresh_shadow). The
  // tray holds 7; a 3rd matching picture clears the three.
  // Honest play: read the whole deal, SEARCH for a complete
  // clearing order first, then play exactly that order through
  // the game's own touch handlers.
  // ---------------------------------------------------------------

  function rectsIntersect(a, b) {
    return a.x < b.x + b.width && a.x + a.width > b.x &&
           a.y < b.y + b.height && a.y + a.height > b.y;
  }

  function captureModel() {
    var model = { tiles: [], trayCounts: {}, trayTotal: 0, trayOrder: [], layer2: [], ok: false };
    if (!controller) return model;
    var layer1 = controller.layer_1_action;
    var layer3 = controller.layer_3_action;
    var layer2 = controller.layer_2_action;
    var trayList = (layer3 && layer3.order_list) || [];
    for (var t = 0; t < trayList.length; t++) {
      var ti = tileIndex(trayList[t]);
      if (ti < 0) continue;
      model.trayCounts[ti] = (model.trayCounts[ti] || 0) + 1;
      model.trayTotal++;
      // The tray's grouped order, tile by tile - the solver
      // needs it because the REMOVE prop parks the FIRST 3
      // tiles of exactly this order.
      model.trayOrder.push(ti);
    }
    if (model.trayTotal === 0 && layer3) {
      try {
        var sz = controller.get_layer_3_size();
        if (typeof sz === 'number') model.trayTotal = sz;
      } catch (_) {}
    }
    if (layer2 && layer2.node && layer2.node.children) {
      var l2 = layer2.node.children;
      for (var u = 0; u < l2.length; u++) {
        if (!l2[u] || !l2[u].active) continue;
        var lc = getTileComponent(l2[u]);
        if (!lc) continue;
        var li = tileIndex(lc);
        if (li < 0) continue;
        model.layer2.push({ comp: lc, node: l2[u], idx: li });
      }
    }
    var children = layer1 && layer1.node && layer1.node.children;
    if (!children) return model;
    var raw = [];
    for (var i = 0; i < children.length; i++) {
      var node = children[i];
      if (!node || !node.active) continue;
      var comp = getTileComponent(node);
      if (!comp) continue;
      var idx = tileIndex(comp);
      if (idx < 0) continue;
      var box = null;
      try {
        var r = comp.get_custom_bounding_box();
        box = { x: r.x, y: r.y, width: r.width, height: r.height };
      } catch (_) {}
      if (!box) continue;
      raw.push({ comp: comp, node: node, idx: idx, box: box, blockers: [], blocks: [] });
    }
    for (var a = 0; a < raw.length; a++) {
      for (var b = a + 1; b < raw.length; b++) {
        if (rectsIntersect(raw[a].box, raw[b].box)) {
          raw[a].blockers.push(b);
          raw[b].blocks.push(a);
        }
      }
    }
    model.tiles = raw;
    model.ok = true;
    return model;
  }

  // v15: simulate a plan on a cloned model (used by the 2-ply
  // segment probe). Mirrors the solver's own grouped-tray
  // rules; the lab twin of this code was verified to produce
  // end states identical to solve3's on every deal tried.
  function trayInsertSim(tray, idx) {
    var pos = tray.length, last = -1, i;
    for (i = 0; i < tray.length; i++) if (tray[i] === idx) last = i;
    if (last >= 0) pos = last + 1;
    tray.splice(pos, 0, idx);
    var cnt = 0;
    for (i = 0; i < tray.length; i++) if (tray[i] === idx) cnt++;
    if (cnt >= 3) {
      var t2 = [];
      for (i = 0; i < tray.length; i++) if (tray[i] !== idx) t2.push(tray[i]);
      tray.length = 0;
      for (i = 0; i < t2.length; i++) tray.push(t2[i]);
      return true;
    }
    return false;
  }

  function applyMovesToModel(model, moves) {
    var alive = {}, cover = [], i, t;
    for (i = 0; i < model.tiles.length; i++) { alive[i] = true; cover.push(model.tiles[i].blockers.length); }
    var tray = (model.trayOrder || []).slice();
    var hold = [];
    (model.layer2 || []).forEach(function(e) { hold.push(e.idx); });
    for (var step = 0; step < moves.length; step++) {
      var mv = moves[step];
      if (mv.remove) {
        if (tray.length === 0) return null;
        var mv3 = tray.slice(0, 3);
        tray = tray.slice(3);
        for (i = 0; i < mv3.length; i++) hold.push(mv3[i]);
        continue;
      }
      if (mv.holdIdx !== undefined) {
        var hi = hold.indexOf(mv.holdIdx);
        if (hi < 0) return null;
        hold.splice(hi, 1);
        if (!trayInsertSim(tray, mv.holdIdx) && tray.length >= 7) return null;
        continue;
      }
      t = mv.tile;
      if (!alive[t] || cover[t] > 0) return null;
      alive[t] = false;
      var bl = model.tiles[t].blocks;
      for (i = 0; i < bl.length; i++) cover[bl[i]]--;
      if (!trayInsertSim(tray, model.tiles[t].idx) && tray.length >= 7) return null;
    }
    var tiles = [], remap = {};
    for (i = 0; i < model.tiles.length; i++) {
      if (!alive[i]) continue;
      remap[i] = tiles.length;
      tiles.push({ idx: model.tiles[i].idx, box: model.tiles[i].box, blockers: [], blocks: [] });
    }
    for (i = 0; i < model.tiles.length; i++) {
      if (!alive[i]) continue;
      var ni = remap[i];
      model.tiles[i].blockers.forEach(function(b) { if (alive[b]) tiles[ni].blockers.push(remap[b]); });
      model.tiles[i].blocks.forEach(function(b) { if (alive[b]) tiles[ni].blocks.push(remap[b]); });
    }
    var trayCounts = {};
    tray.forEach(function(x) { trayCounts[x] = (trayCounts[x] || 0) + 1; });
    return {
      tiles: tiles, trayCounts: trayCounts, trayTotal: tray.length,
      trayOrder: tray,
      layer2: hold.map(function(x) { return { idx: x }; }),
      ok: true
    };
  }

  function scoreLess(a, b) {
    for (var i = 0; i < a.length; i++) { if (a[i] !== b[i]) return a[i] < b[i]; }
    return false;
  }

var lastSolve3TimedOut = false;

  // Solver v3: tray modelled as the game's real grouped order
  // list, plus the game's REMOVE prop as a searchable action
  // (moves the first 3 tray tiles, in grouped order, into the
  // hold layer; they can be tapped back later). The caller asks
  // for the cheapest plan by remove budget: 0, 1, 2, ...
  // Move ordering follows published player strategy: complete a
  // triple > extend a pair > uncover tiles (esp. ones whose type
  // is already in the tray) > avoid opening a new type when the
  // tray already holds 3+ distinct types or has <3 free slots.
  // segTarget (optional): when > 0 the search stops as soon
  // as that many triples have cleared and returns the partial
  // plan - segment planning for big boards, where a
  // whole-board search explodes (see scan mode).
  function solve3(model, budgetMs, variant, removeBudget, segTarget) {
    lastSolve3TimedOut = false;
    var tiles = model.tiles;
    var n = tiles.length;
    var alive = new Uint8Array(n).fill(1);
    var cover = new Int16Array(n);
    for (var i = 0; i < n; i++) cover[i] = tiles[i].blockers.length;
    // ids: 0..n-1 board tiles; n+j = initial hold item j;
    // n+holdCount+j = initial tray item j (in the tray's real
    // grouped order, captured from order_list). Seeding the
    // tray with its real contents lets this one solver plan
    // from ANY state - fresh board or mid-level - including
    // REMOVE plans that park tray tiles and tap them back.
    var holdCount = model.layer2.length;
    var traySeed = model.trayOrder || [];
    var idxOf = function(id) {
      if (id < n) return tiles[id].idx;
      if (id < n + holdCount) return model.layer2[id - n].idx;
      return traySeed[id - n - holdCount];
    };
    var trayList = traySeed.map(function(_, j) { return n + holdCount + j; });
    var holdList = model.layer2.map(function(_, j) { return n + j; });
    // Live count of each picture still on the board (supply),
    // maintained by the dfs move apply/undo below.
    var remainCnt = {};
    for (var rcI = 0; rcI < n; rcI++) remainCnt[tiles[rcI].idx] = (remainCnt[tiles[rcI].idx] || 0) + 1;
    var removesUsed = 0;
    var clearedCount = 0;
    var segEnd = null; // end tray/hold of the found plan (v13 cleanliness choice)
    var moves = [];
    var failed = {};
    var failedCount = 0;
    var expansions = 0;
    var deadline = Date.now() + budgetMs;
    var aborted = false;
    var jseed = (variant || 0) * 104729 + n * 131 + 7;
    function jitter() {
      jseed = (jseed * 1103515245 + 12345) & 0x7fffffff;
      return (jseed / 0x7fffffff) * 24;
    }
    function trayCountOf(idx) {
      var c = 0;
      for (var i = 0; i < trayList.length; i++) if (idxOf(trayList[i]) === idx) c++;
      return c;
    }
    function trayDistinct() {
      var seen = {};
      for (var i = 0; i < trayList.length; i++) seen[idxOf(trayList[i])] = 1;
      return Object.keys(seen).length;
    }
    // Insert id into trayList at its grouped position; returns
    // true when a triple cleared (the 3 same tiles leave the tray).
    function trayInsert(id) {
      var idx = idxOf(id);
      var pos = trayList.length;
      var lastSame = -1;
      for (var i = 0; i < trayList.length; i++) if (idxOf(trayList[i]) === idx) lastSame = i;
      if (lastSame >= 0) pos = lastSame + 1;
      trayList.splice(pos, 0, id);
      if (trayCountOf(idx) >= 3) {
        trayList = trayList.filter(function(x) { return idxOf(x) !== idx; });
        return true;
      }
      return false;
    }
    function stateKey() {
      var s = '';
      for (var i = 0; i < n; i++) s += alive[i];
      s += '|' + trayList.map(idxOf).join(',');
      s += '|' + holdList.map(idxOf).sort().join(',');
      s += '|' + removesUsed;
      return s;
    }
    // Move ordering, tuned from published solver work (the
    // duule/SheepSolver priority function) and player guides:
    // complete a triple >> extend a tray type >> prefer types
    // with deep supply left on the board (a new type whose
    // board supply is nearly exhausted is a trap single) >>
    // uncover tiles, especially ones feeding the tray; near a
    // full tray, only tray types are welcome.
    function scoreMove(idx, newly, isHold) {
      var c = trayCountOf(idx);
      var s = 0;
      if (c === 2) s += 1000;
      else if (c === 1) s += 420;
      else {
        s -= 40;
        if (trayDistinct() >= 3) s -= 260; // keep tray to <=3 types
        if (trayList.length >= 4) s -= 160; // keep free slots
        if (trayList.length >= 5) s -= 200; // near-full: tray types only
        var supply = (remainCnt[idx] || 0) - (isHold ? 0 : 1);
        if (supply >= 3) s += 26;
        else if (supply === 2) s += 8;
        else s -= 24;
      }
      for (var i = 0; i < newly.length; i++) {
        var nt = tiles[newly[i]].idx;
        if (trayCountOf(nt) > 0) s += 170;
        s += 9;
      }
      if (isHold) s -= 15;
      if (variant) s += jitter();
      return s;
    }
    function dfs() {
      if (aborted) return false;
      if (expansions % 200 === 0 && Date.now() > deadline) {
        aborted = true;
        lastSolve3TimedOut = true;
        return false;
      }
      var remaining = 0;
      for (var i = 0; i < n; i++) remaining += alive[i];
      if (remaining === 0 && holdList.length === 0 && trayList.length === 0) {
        if (!segEnd) segEnd = { tray: [], hold: 0 };
        return true;
      }
      if (segTarget > 0 && clearedCount >= segTarget) {
        if (!segEnd) segEnd = { tray: trayList.map(idxOf), hold: holdList.length };
        return true;
      }
      var key = stateKey();
      if (failed[key]) return false;
      expansions++;

      var cand = [];
      for (var t = 0; t < n; t++) {
        if (!alive[t] || cover[t] > 0) continue;
        var idx = tiles[t].idx;
        var clears = trayCountOf(idx) === 2;
        if (!clears && trayList.length + 1 >= 7) continue; // tray-7 death rule
        var newly = [];
        for (var b = 0; b < tiles[t].blocks.length; b++) {
          var under = tiles[t].blocks[b];
          if (alive[under] && cover[under] === 1) newly.push(under);
        }
        cand.push({ tile: t, idx: idx, newly: newly, blocksKey: tiles[t].blocks.join(','), score: scoreMove(idx, newly, false) });
      }
      for (var h = 0; h < holdList.length; h++) {
        var hid = holdList[h];
        var hidx = idxOf(hid);
        var hclears = trayCountOf(hidx) === 2;
        if (!hclears && trayList.length + 1 >= 7) continue;
        cand.push({ holdId: hid, idx: hidx, newly: [], blocksKey: 'h', score: scoreMove(hidx, [], true) });
      }
      cand.sort(function(x, y) { return y.score - x.score; });
      var seen = {};
      for (var c = 0; c < cand.length; c++) {
        var mv = cand[c];
        var sig = mv.idx + '|' + mv.blocksKey;
        if (seen[sig]) continue;
        seen[sig] = 1;
        var savedTray = trayList.slice();
        var savedCleared = clearedCount;
        if (mv.tile !== undefined) {
          alive[mv.tile] = 0;
          remainCnt[mv.idx]--;
          for (var d = 0; d < tiles[mv.tile].blocks.length; d++) cover[tiles[mv.tile].blocks[d]]--;
          if (trayInsert(mv.tile)) clearedCount++;
          moves.push({ tile: mv.tile });
        } else {
          // A hold-layer tap (an initial hold tile, a parked
          // board tile, or a parked tray tile coming back).
          // Identical pictures are interchangeable, so the plan
          // records the PICTURE; the executor taps any matching
          // tile in the hold layer from a fresh capture.
          holdList.splice(holdList.indexOf(mv.holdId), 1);
          if (trayInsert(mv.holdId)) clearedCount++;
          moves.push({ holdIdx: idxOf(mv.holdId) });
        }
        if (dfs()) return true;
        moves.pop();
        trayList = savedTray;
        clearedCount = savedCleared;
        if (mv.tile !== undefined) {
          alive[mv.tile] = 1;
          remainCnt[mv.idx]++;
          for (var e = 0; e < tiles[mv.tile].blocks.length; e++) cover[tiles[mv.tile].blocks[e]]++;
        } else {
          holdList.push(mv.holdId);
        }
        if (aborted) return false;
      }
      // REMOVE prop action: park the first 3 tray tiles in hold.
      if (removesUsed < removeBudget && trayList.length > 0) {
        var savedTray2 = trayList.slice();
        var savedHold = holdList.slice();
        var moved = trayList.slice(0, 3);
        trayList = trayList.slice(3);
        for (var mI = 0; mI < moved.length; mI++) holdList.push(moved[mI]);
        removesUsed++;
        moves.push({ remove: moved.length });
        if (dfs()) return true;
        moves.pop();
        removesUsed--;
        trayList = savedTray2;
        holdList = savedHold;
        if (aborted) return false;
      }
      if (failedCount < 250000) { failed[key] = 1; failedCount++; }
      return false;
    }
    if (dfs()) return { moves: moves.slice(), removes: removesUsed, cleared: clearedCount, endTray: segEnd ? segEnd.tray : trayList.map(idxOf), endHold: segEnd ? segEnd.hold : holdList.length };
    return null;
  }

  // Best-effort solver (his rule, 2026-11-02): when NO complete
  // winning line exists, return the line that clears the MOST.
  // Same real tray rule as the main solver - a move that fills
  // the tray to 7 without completing a triple is never
  // generated, so a best-effort line can stall but can never
  // kill the level by itself. Moves come back as {tile} /
  // {holdIdx} (picture-based hold taps).
  // Undo needs no search action of its own: inside a search,
  // undoing IS backtracking, which the search already does.
  // The game's REDO card is spent by the play executor to
  // recover when a real tap diverges from the plan.
  function solveBest(model, budgetMs, variant, trayCap) {
    // trayCap (v18): the settled tray may never exceed this -
    // his step-by-step method keeps 2 tray slots free, so the
    // greedy driver passes 5; older callers default to 7.
    var cap = trayCap || 7;
    var tiles = model.tiles;
    var n = tiles.length;
    var alive = new Uint8Array(n).fill(1);
    var cover = new Int16Array(n);
    for (var i = 0; i < n; i++) cover[i] = tiles[i].blockers.length;
    var tray = {};
    for (var k in model.trayCounts) tray[k] = model.trayCounts[k];
    var trayTotal = model.trayTotal;
    var holdAlive = model.layer2.map(function() { return 1; });
    var totalTiles = n + model.layer2.length;
    var moves = [];
    var expansions = 0;
    var deadline = Date.now() + budgetMs;
    var aborted = false;
    var jseed = (variant || 0) * 7919 + n * 131 + 23;
    function jitter() {
      jseed = (jseed * 1103515245 + 12345) & 0x7fffffff;
      return (jseed / 0x7fffffff) * 30;
    }
    var best = null;
    var bestScore = -1;
    function trayAfter(idx) {
      var c = (tray[idx] || 0) + 1;
      return c >= 3 ? [0, true] : [c, false];
    }
    function scoreMoveB(idx, newly) {
      var c = tray[idx] || 0;
      var s = 0;
      if (c === 2) s += 1000;
      else if (c === 1) s += 400;
      else s -= 60;
      for (var i = 0; i < newly.length; i++) {
        var nt = tiles[newly[i]].idx;
        if ((tray[nt] || 0) > 0) s += 150;
        s += 8;
      }
      if (variant) s += jitter();
      return s;
    }
    function progressScore() {
      var rem = 0;
      for (var i = 0; i < n; i++) rem += alive[i];
      var hl = 0;
      for (var h = 0; h < holdAlive.length; h++) hl += holdAlive[h];
      var picked = totalTiles - rem - hl;
      var cleared = picked - trayTotal;
      return cleared * 1000 + picked * 10 - trayTotal;
    }
    function dfs() {
      if (aborted) return;
      if (expansions % 200 === 0 && (Date.now() > deadline || expansions > 150000)) { aborted = true; return; }
      expansions++;
      var sc = progressScore();
      if (sc > bestScore) { bestScore = sc; best = moves.slice(); }
      var cand = [];
      for (var t = 0; t < n; t++) {
        if (!alive[t] || cover[t] > 0) continue;
        var idx = tiles[t].idx;
        var after = trayAfter(idx);
        var newTotal = trayTotal + 1 - (after[1] ? 3 : 0);
        if (newTotal > cap || (cap >= 7 && newTotal === 7 && !after[1])) continue;
        if (trayTotal >= 7 && !after[1]) continue;
        var newly = [];
        for (var b = 0; b < tiles[t].blocks.length; b++) {
          var under = tiles[t].blocks[b];
          if (alive[under] && cover[under] === 1) newly.push(under);
        }
        cand.push({ tile: t, idx: idx, newly: newly, blocksKey: tiles[t].blocks.join(','), score: scoreMoveB(idx, newly), after: after, newTotal: newTotal });
      }
      for (var h2 = 0; h2 < holdAlive.length; h2++) {
        if (!holdAlive[h2]) continue;
        var hidx = model.layer2[h2].idx;
        var hafter = trayAfter(hidx);
        var hTotal = trayTotal + 1 - (hafter[1] ? 3 : 0);
        if (hTotal > cap || (cap >= 7 && hTotal === 7 && !hafter[1])) continue;
        if (trayTotal >= 7 && !hafter[1]) continue;
        cand.push({ hold: h2, idx: hidx, newly: [], blocksKey: '', score: scoreMoveB(hidx, []) - 20, after: hafter, newTotal: hTotal });
      }
      cand.sort(function(x, y) { return y.score - x.score; });
      var seen = {};
      for (var c = 0; c < cand.length; c++) {
        var mv = cand[c];
        var sig2 = mv.idx + '|' + mv.blocksKey;
        if (seen[sig2]) continue;
        seen[sig2] = 1;
        var savedTrayVal = tray[mv.idx] || 0;
        if (mv.tile !== undefined) {
          alive[mv.tile] = 0;
          for (var d = 0; d < tiles[mv.tile].blocks.length; d++) cover[tiles[mv.tile].blocks[d]]--;
        } else {
          holdAlive[mv.hold] = 0;
        }
        if (mv.after[0] === 0) delete tray[mv.idx]; else tray[mv.idx] = mv.after[0];
        var prevTotal = trayTotal;
        trayTotal = mv.newTotal;
        moves.push(mv);
        dfs();
        moves.pop();
        trayTotal = prevTotal;
        if (savedTrayVal === 0) delete tray[mv.idx]; else tray[mv.idx] = savedTrayVal;
        if (mv.tile !== undefined) {
          alive[mv.tile] = 1;
          for (var e = 0; e < tiles[mv.tile].blocks.length; e++) cover[tiles[mv.tile].blocks[e]]++;
        } else {
          holdAlive[mv.hold] = 1;
        }
        if (aborted) return;
      }
    }
    dfs();
    if (!best || !best.length) return null;
    return best.map(function(mv) {
      return mv.tile !== undefined ? { tile: mv.tile } : { holdIdx: model.layer2[mv.hold].idx };
    });
  }

  // Shuffle estimate (his ask, 2026-11-02 late): on average,
  // how many shuffle items would it take for a re-deal of the
  // REMAINING board to become honestly winnable? Monte Carlo:
  // permute the remaining tiles' pictures over their positions
  // (exactly what the game's sprite-swap shuffle does - tray
  // and hold are untouched by it) and test each layout with
  // the honest solver. Returns { wins, sims }; the expected
  // number of shuffles is sims/wins (geometric mean).
  function estimateShuffles(model, sims, budgetEach) {
    var tiles = model.tiles;
    var n = tiles.length;
    var wins = 0;
    var done = 0;
    if (n < 3) return { wins: 0, sims: 0 };
    var t0 = Date.now();
    for (var s = 0; s < sims; s++) {
      if (s > 0 && Date.now() - t0 > 15000) break;
      var idxs = tiles.map(function(t) { return t.idx; });
      for (var i = idxs.length - 1; i > 0; i--) {
        var j = Math.floor(Math.random() * (i + 1));
        var tmp = idxs[i]; idxs[i] = idxs[j]; idxs[j] = tmp;
      }
      var simTiles = tiles.map(function(t, k) {
        return { idx: idxs[k], blockers: t.blockers, blocks: t.blocks };
      });
      var simModel = { tiles: simTiles, trayCounts: model.trayCounts, trayTotal: model.trayTotal, trayOrder: model.trayOrder, layer2: model.layer2, ok: true };
      if (solve3(simModel, budgetEach, s + 1, 0)) wins++;
      done++;
    }
    return { wins: wins, sims: done };
  }

  // Shuffle estimator for big boards: judge a re-deal by
  // whether SEGMENTS become playable on it (a full-solve sim
  // almost always times out at this size and would report
  // every shuffle as hopeless). A sim wins when a segment of
  // `target` triples is found within the small budget.
  function estimateShufflesSeg(model, sims, budgetEach, target) {
    var tiles = model.tiles;
    var n = tiles.length;
    var wins = 0;
    var done = 0;
    if (n < 3) return { wins: 0, sims: 0 };
    var t0 = Date.now();
    for (var s = 0; s < sims; s++) {
      if (s > 0 && Date.now() - t0 > 15000) break;
      var idxs = tiles.map(function(t) { return t.idx; });
      for (var i = idxs.length - 1; i > 0; i--) {
        var j = Math.floor(Math.random() * (i + 1));
        var tmp = idxs[i]; idxs[i] = idxs[j]; idxs[j] = tmp;
      }
      var simTiles = tiles.map(function(t, k) {
        return { idx: idxs[k], blockers: t.blockers, blocks: t.blocks };
      });
      var simModel = { tiles: simTiles, trayCounts: model.trayCounts, trayTotal: model.trayTotal, trayOrder: model.trayOrder, layer2: model.layer2, ok: true };
      if (solve3(simModel, budgetEach, s + 1, 0, target)) wins++;
      done++;
    }
    return { wins: wins, sims: done };
  }

  var plan = null;
  var planPos = 0;
  var planModel = null;
  var cycles = 0;
  var divergences = 0;
  var mode = 'scan'; // scan | play | advance | leaving | entering | exiting
  var checking = false; // v28: check-only analysis running (never plays)
  var checkPrevSig = ''; // v30: last board sig seen while a check waits for the board to settle
  var modeSince = 0;
  var lastSig = '';
  var sigStable = 0;
  var notFoundTicks = 0;
  var MAX_CYCLES = 15;
  var MAX_AUTO_SHUFFLES = 3; // per level, automatic shuffle cap (his items are finite)
  var MAX_UNDO_RESCUES = 2; // per level, REDO recoveries after a diverged tap
  var solveAttempt = 0;
  var solveSig = '';
  var planStage = 0;
  var segStage = 0; // v15: price stage of the segment fallback ladder
  var segVariant = 0; // v15: move-ordering variant within a fallback stage
  var candBest = null; // v15: best probed fallback segment so far (plan format)
  var candBestScore = null;
  var candBestMeta = null;
  var removeSettleUntil = 0;
  var removeUsedCount = 0;
  var shuffleUsedCount = 0;
  var shuffleSettleUntil = 0;
  // v17: pending shuffle verification {sig, count, at, tries} -
  // a click_random() call is only believed once the board or
  // the Random count actually moves (see tryShuffleNow).
  var shuffleVerify = null;
  // v18: his step-by-step sequence state - 0 = the last item
  // step has not run since progress was made; 1 = a Remove was
  // just spent and clearing still has not resumed (next stuck
  // goes to Shuffle, not a second Remove).
  var stuckStreak = 0;
  // v20 (his 2026-11-22 rule): Removes spent this level, and
  // the paired-Shuffle flag - every SECOND Remove is followed
  // by a Shuffle used together with it.
  var removeCountLevel = 0;
  var pendingPairShuffle = false;
  var undoUsedCount = 0;
  var bestPlayed = false;
  var bestSig = '';
  // v13 state: level-size baseline for the Remove budget,
  // successful taps this level (walkback depth), and the
  // Undo-walkback stall rescue (mode 'walkback').
  var levelStartTiles = 0;
  var tapsThisLevel = 0;
  var walkbackRounds = 0;
  var walkbackLeft = 0;
  var MAX_WALKBACK_ROUNDS = 2; // per level

  function boardAliveCount() {
    var layer1 = controller && controller.layer_1_action;
    var children = layer1 && layer1.node && layer1.node.children;
    if (!children) return 0;
    var n = 0;
    for (var i = 0; i < children.length; i++) {
      if (children[i] && children[i].active && getTileComponent(children[i])) n++;
    }
    return n;
  }

  function traySizeNow() {
    try { return controller.get_layer_3_size(); } catch (_) { return 0; }
  }

  function holdSizeNow() {
    var layer2 = controller && controller.layer_2_action;
    try { return layer2 && layer2.get_block_size ? layer2.get_block_size() : 0; } catch (_) { return 0; }
  }

  function tapTile(layerAction, comp, node) {
    var world;
    try { world = node.getWorldPosition(); } catch (_) { return false; }
    var point = { x: world.x, y: world.y };
    try { if (layerAction.get_touch_block(point) !== comp) return false; } catch (_) { return false; }
    var event = { getUILocation: function() { return point; } };
    layerAction.touch_start(event);
    layerAction.touch_end(event);
    return true;
  }

  function stopWith(msg) {
    stop();
    if (msg) setStatus(msg);
  }

  function findSceneComp(pred) {
    if (!window.cc || !cc.director || !cc.director.getScene) return null;
    var scene = cc.director.getScene();
    if (!scene) return null;
    var found = null;
    walkAll(scene, function(c) { if (!found && c && pred(c)) found = c; });
    return found;
  }

  function findHomeAction() {
    return findSceneComp(function(c) {
      return typeof c.click_start === 'function' &&
             typeof c.update_game_chance === 'function';
    });
  }

  function findLevelAction() {
    return findSceneComp(function(c) {
      return typeof c.init_lvl === 'function' &&
             typeof c.continue === 'function';
    });
  }

  function findMainAction() {
    try {
      var parent = controller && controller.node && controller.node.parent;
      if (parent && parent.getComponents) {
        var comps = parent.getComponents();
        for (var i = 0; i < comps.length; i++) {
          var c = comps[i];
          if (c && typeof c.next_level === 'function' &&
              typeof c.syn_finish_cur_lvl === 'function') return c;
        }
      }
    } catch (_) {}
    return findSceneComp(function(c) {
      return typeof c.next_level === 'function' &&
             typeof c.syn_finish_cur_lvl === 'function' &&
             typeof c.click_back === 'function';
    });
  }

  function maybeFireWin() {
    if (winFired || !controllerAlive()) return;
    try {
      if (boardAliveCount() === 0 && traySizeNow() === 0 && holdSizeNow() === 0) {
        var ma = findMainAction();
        if (ma) {
          winFired = true;
          ma.next_level();
        }
      }
    } catch (e) { warn('win fire failed:', e); }
  }

  function nodeActiveDeep(node) {
    var n = node;
    while (n) {
      if (n.active === false) return false;
      n = n.parent;
    }
    return true;
  }

  // The level-complete prize popup (PagePrizeAction): its close_page
  // is the game's own claim/close tap - it sends GAME_NEXT to the
  // server and starts the game's own next-level transition.
  function findPrizePage() {
    var c = findSceneComp(function(x) {
      return typeof x.close_page === 'function' &&
             typeof x.next_lvl === 'function' &&
             'prize_label' in x;
    });
    return c && nodeActiveDeep(c.node) ? c : null;
  }

  // The buy-a-prop popup (PageRandomAction). It must NEVER be bought
  // from; if it ever opens for the "random" prop, close it at once.
  function findRandomBuyPage() {
    var c = findSceneComp(function(x) {
      return typeof x.click_buy === 'function' &&
             typeof x.close_page === 'function' &&
             'pop_type' in x;
    });
    return c && nodeActiveDeep(c.node) ? c : null;
  }

  function findRewardAction() {
    return findSceneComp(function(x) {
      return typeof x.claim_reward === 'function' &&
             typeof x.get_reward_list === 'function' &&
             typeof x.click_back === 'function';
    });
  }

  function findRevivePage() {
    var c = findSceneComp(function(x) {
      return typeof x.give_up_click === 'function' &&
             typeof x.click_confirm === 'function';
    });
    return c && nodeActiveDeep(c.node) ? c : null;
  }

  function normDigits(s) {
    var mm = { '၀': '0', '၁': '1', '၂': '2', '၃': '3', '၄': '4', '၅': '5', '၆': '6', '၇': '7', '၈': '8', '၉': '9' };
    return String(s).replace(/[၀-၉]/g, function(ch) { return mm[ch]; });
  }

  function readLevel() {
    var ma = findMainAction();
    var lab = ma && ma.challenge_label;
    if (!lab || !lab.string) return 0;
    var m = normDigits(lab.string).match(/\d+/g);
    if (!m) return 0;
    var n = parseInt(m[m.length - 1], 10);
    return isFinite(n) ? n : 0;
  }

  // Remaining prop counts, from MainAction's own count labels -
  // the numbers the player sees next to the item buttons.
  // -1 = could not be read (panel then never touches the item).
  function readPropCount(labelName) {
    var ma = findMainAction();
    var lab = ma && ma[labelName];
    if (!lab || lab.string === undefined || lab.string === null) return -1;
    var m = normDigits(lab.string).match(/\d+/g);
    if (!m) return -1;
    var n = parseInt(m[m.length - 1], 10);
    return isFinite(n) ? n : -1;
  }
  function readRandomCount() { return readPropCount('random_num_label'); }
  function readRemoveCount() { return readPropCount('remove_num_label'); }
  function readRedoCount() { return readPropCount('redo_num_label'); }

  // After a level: STOP (his 2026-11-22 11:24 form - the
  // level-to-level auto advance is REMOVED at his word: ONE
  // press of Auto Play plays ONE level, then the panel stops
  // and he presses again himself for the next level. The
  // prize popup is left on screen for him to close/claim.)
  function enterPost() {
    var lvNow = readLevel() || lastLevel;
    if (lvNow >= STOP_LEVEL) {
      stopWith('Level ' + STOP_LEVEL + ' ပြီးပါပြီ — တစ်ကျော့ ပြည့်ပါပြီ');
      return;
    }
    stopWith('Level ' + (lvNow || '') + ' ပြီးပါပြီ — နောက် Level အတွက် Auto Play ထပ် နှိပ်ပေးပါ');
  }

  function startAdvance(fromLevel) {
    mode = 'advance';
    advFromLevel = fromLevel || lastLevel || 0;
    advSince = Date.now();
    advPrizeDone = false;
    advBackDone = false;
    advContinueAt = 0;
    advContinueTried = false;
    advHomeEntries = 0;
    plan = null;
    setStatus('Level ' + (advFromLevel || '') + ' ပြီးပါပြီ — နောက် Level ကို အလိုအလျောက် ဆက်သွားနေပါတယ်...');
    schedule(1000);
  }

  function controllerAlive() {
    try {
      return !!(controller && controller.node && controller.node.isValid !== false);
    } catch (_) { return false; }
  }

  // User rule: when no winning line can be found at any price,
  // do NOT leave the level - stop and say so; the user exits the
  // level himself.
  function noWayStop() {
    plan = null;
    stopWith('နည်းလမ်း မရှိပါ — ဒီ Level ကို ကိုယ်တိုင် ထွက်ပေးပါ');
  }

  // The game's own shuffle item (server-reported, count-
  // tracked). The caller enforces the per-level cap. v17: the
  // click is NOT trusted - the game's click_random first asks
  // the server (deal_props_num) and silently does nothing when
  // refused, while earlier versions counted the click as used
  // and moved on (his badge stayed at 2, the board never
  // changed). The click is recorded in shuffleVerify and the
  // scan branch confirms the board/count actually moved,
  // retries once, and only then gives up on Shuffle.
  function tryShuffleNow(boardSig) {
    if (readRandomCount() < 1) return false;
    if (!controller || typeof controller.click_random !== 'function') return false;
    var preCount = readRandomCount();
    try { controller.click_random(); } catch (e) {
      warn('click_random failed:', e);
      return false;
    }
    shuffleUsedCount++;
    shuffleSettleUntil = Date.now() + 2400;
    shuffleVerify = { sig: boardSig || '', count: preCount, at: Date.now(), tries: 1 };
    return true;
  }

  // v13 stall rescue: before declaring "no way", spend Undo
  // (REDO) cards to walk the last few taps back to the board
  // and replan from that earlier state - a human player does
  // exactly this when the tray fills badly. Guarded like the
  // other props: only with stock >= 1 (0 would open the paid
  // buy popup), only if real taps were played this level, and
  // capped per level. Returns true when walkback started.
  function stallRescue() {
    if (walkbackRounds >= MAX_WALKBACK_ROUNDS) return false;
    if (tapsThisLevel < 2) return false;
    if (!controller || typeof controller.click_redo !== 'function') return false;
    var redoAvail = readRedoCount();
    if (redoAvail < 1) return false;
    walkbackRounds++;
    walkbackLeft = Math.min(redoAvail, 3, tapsThisLevel);
    mode = 'walkback';
    modeSince = Date.now();
    plan = null;
    setStatus('လမ်းပိတ်နေလို့ Undo နဲ့ နောက်ဆုံး ' + walkbackLeft + ' လှမ်း ပြန်ဖြုတ်ပြီး အစောပိုင်း အနေအထားကနေ ပြန်တွက်ပါမယ်...');
    return true;
  }

  function tick() {
    if (!running) return;
    refreshCounts();
    try {
      // Safety: the paid buy-a-prop popup must never stay open, and
      // the panel never buys. (It can only appear if the item count
      // hit 0 between the panel's check and the game's handler.)
      if (mode !== 'post' && mode !== 'advance') {
        var bp = findRandomBuyPage();
        if (bp && bp.pop_type === 'random') {
          try { bp.close_page(); } catch (_) {}
          setStatus('ဝယ်ဖို့ popup ကို ပိတ်လိုက်ပါတယ် (ဘယ်တော့မှ မဝယ်ပါ)');
          schedule(900);
          return;
        }
      }
      if (mode === 'walkback') {
        // Undo-walkback in progress: one REDO per tick takes
        // the most recent tray tile back to the board. Ends
        // when the planned steps are undone, the tray empties,
        // or the Undo stock runs out - then replan from scan.
        if (walkbackLeft > 0 && controllerAlive() && traySizeNow() >= 1 &&
            readRedoCount() >= 1 && typeof controller.click_redo === 'function') {
          var redoOk = false;
          try { controller.click_redo(); redoOk = true; } catch (e) { warn('walkback click_redo failed:', e); }
          if (redoOk) {
            walkbackLeft--;
            undoUsedCount++;
            if (tapsThisLevel > 0) tapsThisLevel--;
          } else {
            walkbackLeft = 0;
          }
          schedule(1300);
          return;
        }
        walkbackLeft = 0;
        mode = 'scan';
        solveSig = '';
        planStage = 0;
        solveAttempt = 0;
        bestPlayed = false;
        bestSig = '';
        lastSig = '';
        sigStable = 0;
        plan = null;
        setStatus('နောက်ဆုတ်ပြီးပါပြီ — ပြန်တွက်နေပါတယ်...');
        schedule(600);
        return;
      }
      if (mode === 'advance') {
        // v14 ADVANCE driver: whatever screen the game is on, do
        // the one thing that moves it toward the next board -
        //   prize popup -> close_page (its own close sends
        //     GAME_NEXT and starts the ~10 s boat ride)
        //   board live again -> hand back to scan/play
        //   reward page -> get / back
        //   boat (level) scene -> wait for the ride; if the boat
        //     never sails (the START_NEXT_LVL emit checks the
        //     pre-reply cur_lvl and can route home instead), call
        //     the game's own continue() once, which loads the
        //     next board directly
        //   home scene -> the game threw us out mid-round: the
        //     round is NOT finished (enterPost stops a finished
        //     round before this), so re-enter via click_start
        // The old 'post' flow switched to a passive 'entering'
        // wait after closing the popup, so a home exit mid-round
        // was never recovered - the run just died after one level.
        if (Date.now() - advSince > 240000) {
          stopWith('နောက် Level ကို ဆက်မသွားနိုင်လို့ ရပ်လိုက်ပါတယ်');
          return;
        }
        var pz = findPrizePage();
        if (pz && !advPrizeDone) {
          advPrizeDone = true;
          advContinueAt = Date.now() + 6000;
          setStatus('ဆု popup ပိတ်ပြီး နောက် Level ဆက်သွားပါမယ်...');
          try { pz.close_page(); } catch (_) {}
          schedule(1200);
          return;
        }
        var cc2 = findController();
        if (cc2 && attachController(cc2)) {
          controller = cc2;
          mode = 'scan';
          lastSig = '';
          sigStable = 0;
          schedule(600);
          return;
        }
        var ra = findRewardAction();
        if (ra) {
          var nodes = ra.reward_nodes || [];
          if (nodes.length > 0) {
            var bg = nodes[0] && nodes[0].getChildByName
              ? nodes[0].getChildByName('btn_get') : null;
            if (bg) { try { bg.emit('click'); } catch (_) {} }
            schedule(1500);
            return;
          }
          if (!advBackDone) {
            advBackDone = true;
            try { ra.click_back(); } catch (_) {}
            schedule(1200);
            return;
          }
          schedule(900);
          return;
        }
        var la2 = findLevelAction();
        if (la2) {
          var contAt = advContinueAt || (advSince + 20000);
          if (Date.now() > contAt && !advContinueTried) {
            advContinueTried = true;
            setStatus('လှေ မထွက်လို့ ဂိမ်းရဲ့ continue နဲ့ နောက် Level ကို တိုက်ရိုက် ဆက်သွားပါမယ်...');
            try { la2.continue(); } catch (_) {}
          }
          schedule(1200);
          return;
        }
        var ha3 = findHomeAction();
        if (ha3) {
          if (advFromLevel >= STOP_LEVEL) {
            stopWith('Level ' + STOP_LEVEL + ' ပြီးပါပြီ — တစ်ကျော့ ပြည့်လို့ Auto Play ရပ်လိုက်ပါတယ်');
            return;
          }
          if (advHomeEntries >= 2) {
            stopWith('ဂိမ်းက Home ကို ခဏခဏ ပြန်ထွက်နေလို့ ရပ်လိုက်ပါတယ်');
            return;
          }
          if (Date.now() - lastEnterCall < 5000) { schedule(900); return; }
          lastEnterCall = Date.now();
          advHomeEntries++;
          setStatus('ဂိမ်းက Home ပြန်ထွက်သွားလို့ တစ်ကျော့ မပြီးသေးခင် အလိုအလျောက် ပြန်ဝင်နေပါတယ်...');
          try { ha3.click_start(); } catch (_) {}
          schedule(1500);
          return;
        }
        schedule(900);
        return;
      }
      if (mode === 'exiting') {
        if (exitStep === 0) {
          var maX = findMainAction();
          if (maX) {
            try { maX.click_back(); } catch (_) {}
            exitStep = 1;
            exitSince = Date.now();
            schedule(800);
            return;
          }
          if (Date.now() - exitSince > 4000) {
            try { cc.director.loadScene('home'); } catch (_) {}
            mode = 'leaving';
            modeSince = Date.now();
          }
          schedule(700);
          return;
        }
        // exitStep === 1: confirm give-up on the game's exit popup
        var rv = findRevivePage();
        if (rv) {
          try { rv.give_up_click(); } catch (_) {}
          mode = 'leaving';
          modeSince = Date.now();
          schedule(900);
          return;
        }
        if (Date.now() - exitSince > 6000) {
          try { cc.director.loadScene('home'); } catch (_) {}
          mode = 'leaving';
          modeSince = Date.now();
        }
        schedule(700);
        return;
      }
      if (mode === 'leaving') {
        var ha = findHomeAction();
        if (ha && Date.now() - modeSince < 3500) { schedule(700); return; }
        if (ha) {
          mode = 'entering';
          modeSince = Date.now();
          try { ha.click_start(); } catch (e) {
            stopWith('ပြန်ဝင်လို့ မရလို့ ရပ်လိုက်ပါတယ်');
            return;
          }
          schedule(900);
          return;
        }
        if (Date.now() - modeSince > 12000) {
          stopWith('Home screen မတွေ့လို့ ရပ်လိုက်ပါတယ်');
          return;
        }
        schedule(700);
        return;
      }
      if (mode === 'entering') {
        var c0 = findController();
        if (c0 && attachController(c0)) {
          controller = c0;
          mode = 'scan';
          lastSig = '';
          sigStable = 0;
          schedule(600);
          return;
        }
        if (c0) {
          setStatus('Animation ပြီးအောင် စောင့်နေပါတယ်...');
          schedule(900);
          return;
        }
        setStatus('ဂိမ်းထဲ ဝင်နေပါတယ်...');
        if (Date.now() - modeSince > 90000) {
          stopWith('ဂိမ်းထဲ ပြန်ဝင်မရပါ — ကစားခွင့် ကုန်တာ ဖြစ်နိုင်ပါတယ်');
          return;
        }
        schedule(700);
        return;
      }
      if (!controllerAlive()) {
        controller = findController();
        if (controller && !attachController(controller)) {
          setStatus('Animation ပြီးအောင် စောင့်နေပါတယ်...');
          schedule(900);
          return;
        }
        if (!controller) {
          if (mode === 'play') { enterPost(); return; }
          notFoundTicks = 0;
          var la = findLevelAction();
          if (la) {
            // Level scene without a board: the prize/transition
            // flow is the player's own step now (v19 - no
            // level-to-level driving); just wait for the next
            // board to come up.
            setStatus('နောက် board တက်လာအောင် စောင့်နေပါတယ်...');
            schedule(900);
            return;
          }
          var ha2 = findHomeAction();
          if (ha2) {
            if (Date.now() - lastEnterCall < 5000) { schedule(900); return; }
            lastEnterCall = Date.now();
            try { ha2.click_start(); } catch (_) {}
            mode = 'entering';
            modeSince = Date.now();
            schedule(900);
            return;
          }
          if (mode === 'play') { stopWith('Level ပြီးပါပြီ။'); return; }
          notFoundTicks++;
          if (notFoundTicks > 12) { stopWith('Level ထဲ အရင် ဝင်ပါ'); return; }
          schedule(900);
          return;
        }
      }
      if (mode === 'scan') {
        if (boardAliveCount() === 0 && traySizeNow() === 0 && holdSizeNow() === 0) {
          setStatus('Level စတင်တာ စောင့်နေပါတယ်...');
          schedule(600);
          return;
        }
        if (shuffleSettleUntil) {
          if (Date.now() < shuffleSettleUntil) { schedule(600); return; }
          shuffleSettleUntil = 0;
          lastSig = '';
          sigStable = 0;
          schedule(300);
          return;
        }
        var model0 = captureModel();
        if (!model0.ok || model0.tiles.length === 0) { schedule(600); return; }
        winFired = false;
        var lvSeen = readLevel();
        if (lvSeen) lastLevel = lvSeen;
        if (itemLevel !== lastLevel) {
          // A new level started: solver state resets.
          itemLevel = lastLevel;
          planStage = 0;
          removeUsedCount = 0;
          removeSettleUntil = 0;
          removeCountLevel = 0;
          pendingPairShuffle = false;
          stuckStreak = 0;
          shuffleUsedCount = 0;
          shuffleSettleUntil = 0;
          undoUsedCount = 0;
          bestPlayed = false;
          bestSig = '';
          levelStartTiles = model0.tiles.length;
          tapsThisLevel = 0;
          walkbackRounds = 0;
          walkbackLeft = 0;
        }
        var sig = model0.tiles.length + ':' + model0.trayTotal + ':' +
          model0.tiles.reduce(function(s, t2) { return s + t2.idx * 131 + t2.box.x * 3 + t2.box.y; }, 0);
        // v17 shuffle verification: a shuffle was clicked -
        // believe it only when the board or the Random count
        // actually moved. His phone across three versions:
        // the click was counted as used while the badge stayed
        // at 2 and the board never changed.
        if (shuffleVerify) {
          var cntNow = readRandomCount();
          if (sig !== shuffleVerify.sig ||
              (cntNow >= 0 && cntNow < shuffleVerify.count)) {
            shuffleVerify = null; // it took - fresh planning below
            bestPlayed = false;
            bestSig = '';
          } else if (Date.now() - shuffleVerify.at > 7000) {
            if (shuffleVerify.tries < 2) {
              shuffleVerify.tries++;
              shuffleVerify.at = Date.now();
              try { controller.click_random(); } catch (e) {}
              shuffleSettleUntil = Date.now() + 2400;
              setStatus('Shuffle မပြောင်းသေးလို့ ထပ်နှိပ်နေပါတယ်...');
              schedule(700);
              return;
            }
            shuffleVerify = null;
            shuffleUsedCount = MAX_AUTO_SHUFFLES; // dead for this stall
            setStatus('Shuffle နှိပ်ပေမယ့် ဂိမ်းက မပြောင်းပေးပါ — ကျန်တဲ့ နည်းလမ်းနဲ့ ဆက်လုပ်ပါမယ်');
          } else {
            schedule(700);
            return;
          }
        }
        if (sig === lastSig) sigStable++; else { sigStable = 0; lastSig = sig; }
        if (sigStable < 1) { schedule(550); return; }

        setStatus('အလှည့်ကို scan ဖတ်ပြီး (ကွယ်နေတာတွေ အပါအဝင် ' + model0.tiles.length + ' ခု) နိုင်မယ့် နည်း ကြိုတွေးနေပါတယ်...');
        window.setTimeout(function() {
          if (!running || mode !== 'scan') return;

          // v18 - HIS STEP-BY-STEP METHOD (2026-11-22, replaces
          // the whole-board ladder + segment fallback):
          //  1) scan the board and clear as much as possible
          //     with plain play, always keeping 2 free tray
          //     slots (the settled tray never exceeds 5);
          //  2) when nothing more can be cleared, use Remove
          //     ONCE, then clear as much as possible again;
          //  3) when it still looks unwinnable, use Shuffle
          //     ONCE (verified - v17) and start the sequence
          //     over;
          //  4) only when every item step is spent does the
          //     Undo walkback rescue run; then the panel stops
          //     in place. A greedy line that picks every tile
          //     IS the win - no separate full-board proof.
          // Step 1a: a complete no-item winning plan is the
          // most that can possibly be cleared - look for it
          // first (his standing instruction: scan the board
          // and think out the winning path before playing).
          var full = null;
          for (var fv = 0; fv < 2 && !full; fv++) {
            full = solve3(model0, 8000, fv, 0);
            if (!lastSolve3TimedOut) break;
          }
          if (full) {
            stuckStreak = 0;
            plan = full.moves.map(function(mv) {
              if (mv.remove) return { remove: mv.remove };
              if (mv.holdIdx !== undefined) return { holdIdx: mv.holdIdx };
              return { tile: mv.tile };
            });
            planModel = model0;
            planPos = 0;
            divergences = 0;
            mode = 'play';
            setStatus('နိုင်မယ့် အစီအစဉ် အပြည့် တွေ့ပါပြီ — ဆော့နေပါတယ် (' + plan.length + ' လှမ်း)');
            schedule(300);
            return;
          }
          // Step 1b: clear as much as possible, tray capped
          // at 5 settled tiles (2 slots always free).
          var lineA = solveBest(model0, 7000, 0, 5);
          var lineB = solveBest(model0, 7000, 1, 5);
          var line = (lineB && (!lineA || lineB.length > lineA.length)) ? lineB : lineA;
          if (line && line.length) {
            stuckStreak = 0;
            plan = line;
            planModel = model0;
            planPos = 0;
            divergences = 0;
            mode = 'play';
            setStatus('ရှင်းနိုင်သလောက် ရှင်းနေပါတယ် (' + line.length + ' လှမ်း)...');
            schedule(300);
            return;
          }
          // Nothing more can be cleared safely - item steps.
          // v21 MANUAL form (his 2026-11-22 17:20 word):
          // Undo / Remove / Shuffle are pressed by HIM, not
          // by the panel. The panel stops and tells him what
          // to press; he presses Auto Play again and the
          // sequence continues - the counters survive the
          // stop because they reset only on level change.
          // Step 2: Remove ONCE (an even-numbered Remove
          // asks for the paired Shuffle too - his v20 rule).
          if (stuckStreak === 0 && model0.trayTotal > 0 && readRemoveCount() >= 1) {
            stuckStreak = 1;
            removeCountLevel++;
            var pairTxt = (removeCountLevel % 2 === 0) ? ' — နှစ်ခါမြောက် Remove မို့ Shuffle ပါ တွဲ နှိပ်ပေးပါ' : '';
            stopWith('ဆက် ရှင်းလို့ မရတော့ပါ — Remove တစ်ခါ ကိုယ်တိုင် နှိပ်ပေးပါ' + pairTxt + '၊ ပြီးရင် Auto Play ထပ် နှိပ်ပေးပါ');
            return;
          }
          // Step 3: Shuffle ONCE, then the sequence restarts.
          if (shuffleUsedCount < MAX_AUTO_SHUFFLES && readRandomCount() >= 1) {
            shuffleUsedCount++;
            stuckStreak = 0;
            stopWith('မနိုင်တော့ဘူးလို့ ထင်ရပါတယ် — Shuffle တစ်ခါ ကိုယ်တိုင် နှိပ်ပေးပါ၊ ပြီးရင် Auto Play ထပ် နှိပ်ပေးပါ (ဒီ Level မှာ Shuffle အကြံပြု ' + shuffleUsedCount + '/၃)');
            return;
          }
          // Last resort: Undo (replaces the auto walkback),
          // up to 3 prompts per level.
          if (walkbackRounds < 3 && readRedoCount() >= 1) {
            walkbackRounds++;
            stopWith('နောက်ဆုံး နည်းလမ်း — Undo တစ်ခါ ကိုယ်တိုင် နှိပ်ပေးပါ၊ ပြီးရင် Auto Play ထပ် နှိပ်ပေးပါ (Undo အကြံပြု ' + walkbackRounds + '/၃)');
            return;
          }
          noWayStop();
          return;
        }, 60);
        return;
      }
      // mode === 'play'
      if (boardAliveCount() === 0 && traySizeNow() === 0 && holdSizeNow() === 0) {
        playEmptyTicks++;
        if (playEmptyTicks < 2) { schedule(900); return; }
        playEmptyTicks = 0;
        maybeFireWin();
        enterPost();
        return;
      }
      playEmptyTicks = 0;
      if (traySizeNow() >= 7) {
        stopWith('Tray ပြည့်သွားလို့ ရပ်လိုက်ပါတယ်');
        return;
      }
      if (!plan || planPos >= plan.length) {
        mode = 'scan';
        lastSig = '';
        sigStable = 0;
        schedule(400);
        return;
      }
      if (removeSettleUntil && Date.now() < removeSettleUntil) { schedule(500); return; }
      removeSettleUntil = 0;
      var mv = plan[planPos];
      var tapped = false;
      if (mv.remove) {
        // Planned Remove-card step: the game's own click_remove
        // (server-reported, count-tracked) parks the first 3 tray
        // tiles in the hold layer; wait for it to settle, then
        // continue with the next planned step.
        if (readRemoveCount() < 1 || typeof controller.click_remove !== 'function') {
          plan = null;
          mode = 'scan';
          lastSig = '';
          sigStable = 0;
          schedule(400);
          return;
        }
        try { controller.click_remove(); } catch (e) { warn('click_remove failed:', e); }
        removeUsedCount++;
        planPos++;
        moveCount++;
        removeSettleUntil = Date.now() + 1700;
        setStatus('Remove ကတ် သုံးပြီး tray ကို ဘေးဖယ်ထားပါတယ် (ဒီ Level မှာ ' + removeUsedCount + ' ခု သုံးပြီး)');
        schedule(1750);
        return;
      }
      if (mv.tile !== undefined) {
        var tile = planModel.tiles[mv.tile];
        var stillOk = tile && tile.node && tile.node.active;
        if (stillOk) {
          try { stillOk = !!tile.comp.can_touch() && tileIndex(tile.comp) === tile.idx; } catch (_) { stillOk = false; }
        }
        if (stillOk) tapped = tapTile(controller.layer_1_action, tile.comp, tile.node);
      } else if (mv.holdIdx !== undefined) {
        // Hold tap by picture: identical pictures are
        // interchangeable, so take any matching tile currently in
        // the hold layer (fresh capture - the hold layer changes
        // whenever a Remove card is used).
        var fm = captureModel();
        var he = null;
        if (fm.ok) {
          for (var hi2 = 0; hi2 < fm.layer2.length; hi2++) {
            var ent = fm.layer2[hi2];
            if (ent.idx === mv.holdIdx && ent.node && ent.node.active) { he = ent; break; }
          }
        }
        if (he) tapped = tapTile(controller.layer_2_action, he.comp, he.node);
      }
      if (!tapped) {
        divergences++;
        // Undo (REDO) recovery: the plan and the real board
        // diverged after at least one successful tap - the
        // likeliest cause is the last tap landing differently
        // than planned. REDO returns the most recent tray tile
        // to the board, restoring the pre-tap state; then we
        // replan from scratch. Guarded exactly like the other
        // props: only with stock >= 1 (a 0 count would open
        // the paid buy popup, which we never touch), capped
        // per level.
        if (divergences === 1 && planPos > 0 && undoUsedCount < MAX_UNDO_RESCUES && readRedoCount() >= 1 && typeof controller.click_redo === 'function') {
          try { controller.click_redo(); } catch (e) { warn('click_redo failed:', e); }
          undoUsedCount++;
          plan = null;
          mode = 'scan';
          lastSig = '';
          sigStable = 0;
          divergences = 0;
          setStatus('အစီအစဉ် လွဲသွားလို့ Undo သုံးပြီး နောက်ဆုံး တစ်လှမ်း ပြန်ဖြုတ်လိုက်ပါတယ် — အစကနေ ပြန်တွက်နေပါတယ် (ဒီ Level မှာ Undo ' + undoUsedCount + ' ခု သုံးပြီး)');
          schedule(1200);
          return;
        }
        if (divergences >= 2) {
          // Real board no longer matches the plan: stop in place
          // (user rule: never exit the level by itself).
          plan = null;
          noWayStop();
          return;
        }
        plan = null;
        mode = 'scan';
        lastSig = '';
        sigStable = 0;
        schedule(400);
        return;
      }
      planPos++;
      moveCount++;
      tapsThisLevel++;
      // Human pace (v13): a person does not tap metronome-
      // evenly - vary the gap, with a longer breather every
      // few taps.
      var tapDelay = 520 + Math.floor(Math.random() * 430);
      if (moveCount % 9 === 0) tapDelay += 650;
      schedule(tapDelay);
    } catch (e) {
      warn('Autoplay error:', e);
      stopWith('အမှား ဖြစ်လို့ ရပ်လိုက်ပါတယ်');
    }
  }

  function schedule(ms) {
    window.clearTimeout(timer);
    if (running) timer = window.setTimeout(tick, ms || 550);
  }

  function stop() {
    running = false;
    plan = null;
    window.clearTimeout(timer);
    try { localStorage.removeItem('ms_round_active'); } catch (_) {}
    setUI(false);
  }

  // v28 CHECK (စီစစ်) - his ask 2026-11-24: know the win
  // chance BEFORE playing. Pure analysis of the current board:
  //   1) a full no-item winning plan (solve3, both orderings);
  //   2) the longest greedy clearing line (tray cap 5) - a
  //      line covering every tile is also a win;
  //   3) a full plan using Remove x1..x3 (up to the stock the
  //      panel reads), smallest price first.
  // The result is only REPORTED in the status line - no tile
  // is ever tapped, no item is used, and Auto Play is never
  // started. He then decides himself: play, or leave and
  // re-enter for a new deal.
  function startCheck() {
    if (checking) return;
    if (running) {
      setStatus('Auto Play ဆော့နေတုန်း မစီစစ်နိုင်ပါ — အရင် Stop နှိပ်ပါ');
      return;
    }
    checking = true;
    checkPrevSig = '';
    paintSeg(segCheck, true);
    setStatus('🔍 စီစစ်နေပါတယ် — board ကို ဖတ်ပြီး နိုင်ချေ တွက်နေပါတယ် (အချိန် နည်းနည်း ကြာနိုင်ပါတယ်)...');
    window.setTimeout(function() { runCheck(0); }, 350);
  }
  // v30 fix (his 2026-11-24 report: "စစဝင်ဝင်ခြင်း စစ်လို့မရ"):
  // the first version read the board ONCE, 350 ms after the
  // press, and gave up if it was not readable yet - but right
  // after entering a level the controller is often not
  // attached yet, or the tiles are still dealing, so the check
  // failed at once even with a full board on screen. The Auto
  // Play loop survives the same moment by retrying silently;
  // the check now waits the same way: re-find/attach the
  // controller, retry the capture for up to ~18 s, and require
  // two identical captures ~900 ms apart (board settled, not
  // mid-deal) before analysing.
  function runCheck(attempt) {
    if (!checking) return; // cancelled by Auto Play / Stop
    if (!controllerAlive()) {
      controller = findController();
      if (controller) attachController(controller);
    }
    var m = captureModel();
    if (!m || !m.ok || !m.tiles || m.tiles.length === 0) {
      if (attempt < 20) {
        setStatus('🔍 စီစစ်ဖို့ board အဆင်သင့် ဖြစ်အောင် စောင့်နေပါတယ်...');
        window.setTimeout(function() { runCheck(attempt + 1); }, 900);
        return;
      }
      checking = false;
      paintSeg(segCheck, false);
      setStatus('🔍 စီစစ်လို့ မရပါ — Level board ပေါ်မှာ ရှိနေမှ စီစစ်နိုင်ပါတယ်');
      return;
    }
    var sig = m.tiles.length + ':' + m.trayTotal + ':' +
      m.tiles.reduce(function(s, t2) { return s + t2.idx * 131 + t2.box.x * 3 + t2.box.y; }, 0);
    if (sig !== checkPrevSig) {
      checkPrevSig = sig;
      if (attempt < 20) {
        setStatus('🔍 board တည်ငြိမ်အောင် စောင့်နေပါတယ်...');
        window.setTimeout(function() { runCheck(attempt + 1); }, 900);
        return;
      }
    }
    checking = false;
    paintSeg(segCheck, false);
    analyzeCheck(m);
  }
  // v31 CORRECTED (his 2026-11-24 09:44 clarification): Auto
  // Play itself is NOT changed - the စီစစ် button uses the
  // SAME checking method Auto Play's scan uses (step 1a: a
  // full no-item plan, both orderings; step 1b: the longest
  // clearing line, tray capped at 5), reports the result and
  // stops. v32 (his 2026-11-24 10:50 ask): ON TOP of that
  // method the check also reports how many Remove uses a
  // win would take - still check-only, Auto Play untouched.
  function analyzeCheck(m) {
    var total = m.tiles.length;
    var timedOut = false;
    var plan = null;
    for (var fv = 0; fv < 2 && !plan; fv++) {
      plan = solve3(m, 8000, fv, 0);
      if (lastSolve3TimedOut) timedOut = true; else break;
    }
    if (plan) {
      setStatus('🔍 စီစစ် ပြီးပါပြီ — ✅ တစ်ခါထဲ အဆုံးထိ နိုင်မယ့် လမ်း ရှိပါတယ် (item မလိုပါ)။ နိုင်ချေ အလွန်များပါတယ် — Auto Play နှိပ်ရင် ဒီလမ်းအတိုင်း ဆော့ပါမယ်');
      return;
    }
    var lineA = solveBest(m, 7000, 0, 5);
    var lineB = solveBest(m, 7000, 1, 5);
    var line = (lineB && (!lineA || lineB.length > lineA.length)) ? lineB : lineA;
    var bestLen = line ? line.length : 0;
    if (bestLen >= total) {
      setStatus('🔍 စီစစ် ပြီးပါပြီ — ✅ တစ်ခါထဲ အဆုံးထိ ရှင်းနိုင်မယ့် လမ်း ရှိပါတယ် (item မလိုပါ)။ နိုင်ချေ အလွန်များပါတယ် — Auto Play နှိပ်ရင် ဒီလမ်းအတိုင်း ဆော့ပါမယ်');
      return;
    }
    // v32 (his ask 2026-11-24 10:50): also check HOW MANY
    // Remove uses a win would take - a full plan priced at
    // Remove x1, x2, x3 (up to the stock the panel reads),
    // smallest first. Check-only; Auto Play is untouched.
    var stock = readRemoveCount();
    var maxK = stock >= 0 ? Math.min(3, stock) : 3;
    var winK = 0;
    for (var k = 1; k <= maxK && !winK; k++) {
      for (var kv = 0; kv < 2 && !winK; kv++) {
        if (solve3(m, 6000, kv, k)) winK = k;
        else if (lastSolve3TimedOut) timedOut = true; else break;
      }
    }
    if (winK) {
      setStatus('🔍 စီစစ် ပြီးပါပြီ — ✅ နိုင်မယ့် လမ်း ရှိပါတယ် — Remove ' + winK + ' ကြိမ် သုံးရပါမယ် (လက်ရှိ Remove ' + (stock >= 0 ? stock : '?') + ' ကြိမ်)။ နိုင်ချေ များပါတယ်');
      return;
    }
    var pct = total ? Math.round(100 * bestLen / total) : 0;
    var tail;
    if (pct >= 70) tail = 'နိုင်ချေ အသင့်အတင့် ရှိပါတယ် (item တွေ လိုနိုင်ပါတယ်)';
    else if (pct >= 40) tail = 'နိုင်ချေ နည်းပါတယ်';
    else tail = 'နိုင်ချေ အလွန် နည်းပါတယ် — deal အသစ် အတွက် ထွက်/ပြန်ဝင် လုပ်တာ ပိုကောင်းပါမယ်';
    setStatus('🔍 စီစစ် ပြီးပါပြီ — တစ်ခါထဲ နိုင်မယ့် လမ်း မတွေ့ပါ။ ရှင်းနိုင်သလောက်: ကတ် ' + total + ' ခုထဲက ' + bestLen + ' ခု (~' + pct + '%) — ' + tail + (timedOut ? ' (ရှာချိန် မလောက်လို့ နောက်ထပ် လမ်း ရှိနိုင်ပါသေးတယ်)' : ''));
  }
  function startAuto() {
    if (running) return;
    checking = false;
    paintSeg(segCheck, false);
    running = true;
    // v14: mark the round as in progress so a page reload
    // mid-round resumes it (see the boot check at the bottom).
    try { localStorage.setItem('ms_round_active', String(Date.now())); } catch (_) {}
    moveCount = 0;
    cycles = 0;
    divergences = 0;
    plan = null;
    winFired = false;
    postBackDone = false;
    postPrizeDone = false;
    playEmptyTicks = 0;
    lastLevel = 0;
    solveAttempt = 0;
    solveSig = '';
    planStage = 0;
    segStage = 0;
    segVariant = 0;
    candBest = null;
    candBestScore = null;
    candBestMeta = null;
    removeUsedCount = 0;
    removeSettleUntil = 0;
    itemLevel = 0;
    shuffleUsedCount = 0;
    shuffleSettleUntil = 0;
    shuffleVerify = null;
    // v21: the item-sequence counters (stuckStreak,
    // removeCountLevel, shuffleUsedCount, walkbackRounds) are
    // NOT reset here - items are manual now, so the sequence
    // must survive his stop/press cycles within a level.
    // They reset on level change (the itemLevel block).
    undoUsedCount = 0;
    bestPlayed = false;
    bestSig = '';
    levelStartTiles = 0;
    tapsThisLevel = 0;
    walkbackRounds = 0;
    walkbackLeft = 0;
    mode = 'scan';
    lastSig = '';
    sigStable = 0;
    setUI(true);
    schedule(200);
  }
  segPlay.addEventListener('click', startAuto);
  segCheck.addEventListener('click', startCheck);
  segStop.addEventListener('click', function() {
    if (checking) {
      checking = false;
      paintSeg(segCheck, false);
      setStatus('စီစစ် ရပ်လိုက်ပါတယ်');
      return;
    }
    if (running) stop();
  });

  discoverTimer = window.setInterval(function() {
    refreshCounts();
    if (patched) return;
    var c = findController();
    if (c) attachController(c);
  }, 1200);

  // v14 auto-resume: a WebView page reload kills this panel
  // instance mid-round (the app shell reloads the page on load
  // errors). If a round was started within the last 2 hours and
  // never finished or stopped (stop() clears the mark), pick it
  // up again - one press still plays the whole round.
  try {
    var raTs = parseInt(localStorage.getItem('ms_round_active') || '0', 10);
    if (raTs && Date.now() - raTs < 2 * 60 * 60 * 1000) {
      startAuto();
      setStatus('စာမျက်နှာ ပြန်တက်လာလို့ တစ်ကျော့ကို ဆက်ဆော့နေပါတယ်...');
    }
  } catch (_) {}
})();
