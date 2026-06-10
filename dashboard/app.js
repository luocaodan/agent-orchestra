// Agent Orchestra dashboard — generic SSE-driven renderer.
// Pure-ish core: handleEvent(ev) mutates `state`, then targeted DOM updaters run.

/* ============================ State ============================ */

const MAX_MSGS = 200;

const state = {
  meta: null,
  phase: null,
  agents: new Map(),     // id -> {id,name,role,emoji,group,status,detail,msgs:[]}
  agentOrder: [],
  groups: [],            // group names in order of first appearance
  edges: [],             // {from,to,label,kind}
  artifacts: new Map(),  // id -> artifact
  artifactOrder: [],
  verdict: null,
  done: null,
  eventCount: 0,
  selectedAgent: null,
  autoFollow: true,
};

/* ============================ DOM refs ============================ */

const $ = (id) => document.getElementById(id);
const el = {
  title: $('run-title'), subtitle: $('run-subtitle'),
  phaseWrap: $('phase-wrap'),
  modeBadge: $('mode-badge'), modeText: $('mode-text'),
  counters: $('counters'),
  doneBadge: $('done-badge'), doneText: $('done-text'),
  reconnect: $('reconnect-pill'),
  tickerText: $('ticker-text'),
  svg: $('dag-svg'),
  edgesLayer: $('edges-layer'), labelsLayer: $('labels-layer'),
  nodesLayer: $('nodes-layer'), fxLayer: $('fx-layer'),
  dagEmpty: $('dag-empty'),
  chips: $('agent-chips'),
  feed: $('feed'), feedScroll: $('feed-scroll'), feedEmpty: $('feed-empty'),
  followBtn: $('follow-btn'),
  artGrid: $('artifacts-grid'), artEmpty: $('artifacts-empty'),
  artCounters: $('artifact-counters'),
  vBanner: $('verdict-banner'), vbTitle: $('vb-title'), vbConf: $('vb-conf'),
  overlay: $('verdict-overlay'), vTitle: $('v-title'), vBody: $('v-body'),
  confFill: $('conf-fill'), confNum: $('conf-num'),
  vContinue: $('verdict-continue'),
};

const STATUS_COLORS = {
  idle: '#5c6470', thinking: '#a78bfa', tool: '#fbbf24',
  waiting: '#22d3ee', done: '#34d399', error: '#f87171',
};

/* ============================ Utilities ============================ */

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function truncate(s, n) {
  s = String(s ?? '');
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

/* ============================ Markdown-lite ============================ */

function inlineMd(escaped) {
  return escaped
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[([A-Z]\d{1,3})\]/g, '<span class="cite">$1</span>');
}

function renderMd(src) {
  const lines = escapeHtml(src).split(/\r?\n/);
  const out = [];
  let list = null; // 'ul' | 'ol'
  let para = [];
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  const flushPara = () => {
    if (para.length) { out.push(`<p>${inlineMd(para.join(' '))}</p>`); para = []; }
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const t = line.trim();
    if (!t) { flushPara(); closeList(); continue; }
    let m;
    if ((m = t.match(/^###\s+(.*)/))) { flushPara(); closeList(); out.push(`<h3>${inlineMd(m[1])}</h3>`); }
    else if ((m = t.match(/^##\s+(.*)/))) { flushPara(); closeList(); out.push(`<h2>${inlineMd(m[1])}</h2>`); }
    else if (/^---+$/.test(t)) { flushPara(); closeList(); out.push('<hr>'); }
    else if ((m = t.match(/^-\s+(.*)/))) {
      flushPara();
      if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; }
      out.push(`<li>${inlineMd(m[1])}</li>`);
    } else if ((m = t.match(/^\d+[.)]\s+(.*)/))) {
      flushPara();
      if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; }
      out.push(`<li>${inlineMd(m[1])}</li>`);
    } else { closeList(); para.push(t); }
  }
  flushPara(); closeList();
  return out.join('');
}

/* ============================ Event core ============================ */

function handleEvent(ev) {
  if (!ev || typeof ev !== 'object' || !ev.type) return;
  state.eventCount++;
  switch (ev.type) {
    case 'run_meta': {
      state.meta = ev;
      updateMeta();
      break;
    }
    case 'phase': {
      state.phase = ev;
      updatePhase();
      break;
    }
    case 'agent': {
      if (!state.agents.has(ev.id)) {
        const group = ev.group || 'default';
        if (!state.groups.includes(group)) state.groups.push(group);
        state.agents.set(ev.id, {
          id: ev.id, name: ev.name || ev.id, role: ev.role || '',
          emoji: ev.emoji || '🤖', group,
          status: 'idle', detail: '', msgs: [], typed: 0,
        });
        state.agentOrder.push(ev.id);
        addAgentNode(ev.id);
        addAgentChip(ev.id);
        layoutDag();
        if (!state.selectedAgent) selectAgent(ev.id, { keepFollow: true });
      }
      break;
    }
    case 'status': {
      const a = state.agents.get(ev.id);
      if (a) {
        a.status = ev.status || 'idle';
        a.detail = ev.detail || '';
        updateAgentStatus(ev.id);
      }
      break;
    }
    case 'msg': {
      const a = state.agents.get(ev.id);
      if (a) {
        a.msgs.push(ev);
        if (a.msgs.length > MAX_MSGS) a.msgs.splice(0, a.msgs.length - MAX_MSGS);
        onMsg(ev);
      }
      break;
    }
    case 'edge': {
      state.edges.push(ev);
      addEdge(state.edges.length - 1);
      break;
    }
    case 'artifact': {
      const isNew = !state.artifacts.has(ev.id);
      state.artifacts.set(ev.id, ev);
      if (isNew) state.artifactOrder.push(ev.id);
      upsertArtifactCard(ev.id, isNew);
      updateArtifactCounters();
      break;
    }
    case 'verdict': {
      state.verdict = ev;
      showVerdict();
      break;
    }
    case 'log': {
      setTicker(ev.text);
      break;
    }
    case 'done': {
      state.done = ev;
      showDone();
      break;
    }
  }
  updateCounters();
}

/* ============================ Header / ticker ============================ */

function updateMeta() {
  const m = state.meta;
  el.title.textContent = m.title || 'Agent Orchestra';
  el.subtitle.textContent = m.subtitle || '';
  document.title = m.title || 'Agent Orchestra';
  if (m.accent) document.documentElement.style.setProperty('--accent', m.accent);
  el.modeBadge.classList.add('show');
  el.modeBadge.classList.toggle('live', m.mode === 'LIVE');
  el.modeBadge.classList.toggle('replay', m.mode !== 'LIVE');
  el.modeText.textContent = m.mode || 'REPLAY';
}

function updatePhase() {
  const old = el.phaseWrap.querySelector('.phase-step, .phase-empty');
  if (old) {
    old.classList.add('leaving');
    setTimeout(() => old.remove(), 380);
  }
  const step = document.createElement('span');
  step.className = 'phase-step';
  const detail = state.phase.detail
    ? `<span class="ph-detail">${escapeHtml(state.phase.detail)}</span>` : '';
  step.innerHTML = `<span class="ph-name">${escapeHtml(state.phase.name)}</span>${detail}`;
  el.phaseWrap.appendChild(step);
}

function updateCounters() {
  el.counters.textContent = `${state.agents.size} agents · ${state.eventCount} events`;
}

function setTicker(text) {
  el.tickerText.textContent = text || '';
  el.tickerText.classList.remove('flash');
  void el.tickerText.offsetWidth; // restart animation
  el.tickerText.classList.add('flash');
}

function showDone() {
  el.doneBadge.classList.add('show');
  el.doneText.textContent = 'Run complete' +
    (state.done.summary ? ` — ${state.done.summary}` : '');
  el.doneText.title = state.done.summary || '';
  if (state.done.summary) setTicker(state.done.summary);
}

/* ============================ DAG ============================ */

const NODE_W = 170, NODE_H = 64, ROW_H = 112, ROW_TOP = 36;
const SVGNS = 'http://www.w3.org/2000/svg';
const nodePos = new Map();   // id -> {x,y} (top-left)
const nodeEls = new Map();   // id -> {g, dot, detail}
const edgeEls = [];          // {path, labelG, labelRect, labelText}

function svgEl(tag, attrs = {}) {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

function addAgentNode(id) {
  const a = state.agents.get(id);
  el.dagEmpty.style.display = 'none';

  const g = svgEl('g', { class: 'dag-node entering' });
  g.dataset.id = id;
  const inner = svgEl('g', { class: 'node-g' });

  inner.appendChild(svgEl('rect', {
    class: 'node-bg', width: NODE_W, height: NODE_H, rx: 10,
  }));
  const emoji = svgEl('text', { class: 'node-emoji', x: 12, y: 41 });
  emoji.textContent = a.emoji;
  inner.appendChild(emoji);
  const name = svgEl('text', { class: 'node-name', x: 48, y: 24 });
  name.textContent = truncate(a.name, 15);
  inner.appendChild(name);
  const role = svgEl('text', { class: 'node-role', x: 48, y: 39 });
  role.textContent = truncate(a.role, 22);
  inner.appendChild(role);
  const detail = svgEl('text', { class: 'node-detail', x: 48, y: 54 });
  inner.appendChild(detail);
  const dot = svgEl('circle', {
    class: 'status-dot', cx: NODE_W - 13, cy: 13, r: 4.5,
    fill: STATUS_COLORS.idle,
  });
  inner.appendChild(dot);

  g.appendChild(inner);
  g.addEventListener('click', () => {
    state.autoFollow = false;
    updateFollowBtn();
    selectAgent(id);
  });
  el.nodesLayer.appendChild(g);
  nodeEls.set(id, { g, inner, dot, detail });
  setTimeout(() => g.classList.remove('entering'), 600);
}

function layoutDag() {
  const box = el.svg.getBoundingClientRect();
  const W = Math.max(box.width, 420);
  const byGroup = new Map(state.groups.map((gr) => [gr, []]));
  for (const id of state.agentOrder) {
    const a = state.agents.get(id);
    byGroup.get(a.group).push(id);
  }
  state.groups.forEach((gr, row) => {
    const ids = byGroup.get(gr);
    const n = ids.length;
    if (!n) return;
    const slot = W / n;
    ids.forEach((id, i) => {
      const x = slot * i + (slot - NODE_W) / 2;
      const y = ROW_TOP + row * ROW_H;
      nodePos.set(id, { x, y });
      const ne = nodeEls.get(id);
      ne.inner.style.transform = `translate(${x}px, ${y}px)`;
    });
  });
  const H = Math.max(box.height, ROW_TOP + state.groups.length * ROW_H + 20);
  el.svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  el.svg.setAttribute('preserveAspectRatio', 'xMidYMin meet');
  // re-route all edges after node moves (after transition settles)
  state.edges.forEach((_, i) => routeEdge(i, false));
  setTimeout(() => state.edges.forEach((_, i) => routeEdge(i, false)), 580);
}

function edgePathD(e) {
  const f = nodePos.get(e.from), t = nodePos.get(e.to);
  if (!f || !t) return null;
  const fc = { x: f.x + NODE_W / 2, y: f.y + NODE_H / 2 };
  const tc = { x: t.x + NODE_W / 2, y: t.y + NODE_H / 2 };
  let p1, p2;
  if (Math.abs(fc.y - tc.y) > 10) {
    const down = tc.y > fc.y;
    p1 = { x: fc.x, y: down ? f.y + NODE_H : f.y };
    p2 = { x: tc.x, y: down ? t.y : t.y + NODE_H };
    const dy = (p2.y - p1.y) * 0.5;
    return `M ${p1.x} ${p1.y} C ${p1.x} ${p1.y + dy}, ${p2.x} ${p2.y - dy}, ${p2.x} ${p2.y}`;
  }
  // same row: arc over the top
  const left = fc.x < tc.x;
  p1 = { x: left ? f.x + NODE_W : f.x, y: fc.y };
  p2 = { x: left ? t.x : t.x + NODE_W, y: tc.y };
  const lift = 46;
  return `M ${p1.x} ${p1.y} C ${p1.x + (left ? 40 : -40)} ${p1.y - lift}, ${p2.x + (left ? -40 : 40)} ${p2.y - lift}, ${p2.x} ${p2.y}`;
}

function addEdge(idx) {
  const e = state.edges[idx];
  const path = svgEl('path', { class: `edge-path edge-${e.kind || 'flow'}` });
  el.edgesLayer.appendChild(path);
  let labelG = null, labelRect = null, labelText = null;
  if (e.label) {
    labelG = svgEl('g');
    labelRect = svgEl('rect', { class: 'edge-label-bg', rx: 8, height: 16 });
    labelText = svgEl('text', { class: 'edge-label-text' });
    labelText.textContent = truncate(e.label, 26);
    labelG.appendChild(labelRect);
    labelG.appendChild(labelText);
    el.labelsLayer.appendChild(labelG);
  }
  edgeEls[idx] = { path, labelG, labelRect, labelText };
  routeEdge(idx, true);
}

function routeEdge(idx, animateDot) {
  const ee = edgeEls[idx];
  if (!ee) return;
  const d = edgePathD(state.edges[idx]);
  if (!d) return;
  ee.path.setAttribute('d', d);
  if (ee.labelG) {
    try {
      const len = ee.path.getTotalLength();
      const mid = ee.path.getPointAtLength(len / 2);
      // measure text after it's in DOM
      const tw = ee.labelText.getComputedTextLength
        ? Math.max(ee.labelText.getComputedTextLength(), 12) : 40;
      ee.labelRect.setAttribute('x', mid.x - tw / 2 - 6);
      ee.labelRect.setAttribute('y', mid.y - 8);
      ee.labelRect.setAttribute('width', tw + 12);
      ee.labelText.setAttribute('x', mid.x - tw / 2);
      ee.labelText.setAttribute('y', mid.y + 3.5);
    } catch { /* path not rendered yet */ }
  }
  if (animateDot) animateEdgeDot(ee.path);
}

function animateEdgeDot(path) {
  let len;
  try { len = path.getTotalLength(); } catch { return; }
  if (!len) return;
  const dot = svgEl('circle', { class: 'edge-dot', r: 3.5 });
  el.fxLayer.appendChild(dot);
  const dur = 750;
  const start = performance.now();
  (function tick(now) {
    const k = Math.min((now - start) / dur, 1);
    const ease = k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    let p;
    try { p = path.getPointAtLength(ease * len); } catch { dot.remove(); return; }
    dot.setAttribute('cx', p.x);
    dot.setAttribute('cy', p.y);
    if (k < 1) requestAnimationFrame(tick);
    else dot.remove();
  })(start);
}

function updateAgentStatus(id) {
  const a = state.agents.get(id);
  const ne = nodeEls.get(id);
  if (!ne) return;
  ne.dot.setAttribute('fill', STATUS_COLORS[a.status] || STATUS_COLORS.idle);
  ne.dot.classList.toggle('glow', a.status === 'thinking');
  ne.g.classList.toggle('st-thinking', a.status === 'thinking');
  ne.detail.textContent = truncate(a.detail, 24);
  updateChipDot(id);
}

window.addEventListener('resize', () => { if (state.agents.size) layoutDag(); });

/* ============================ Transcript ============================ */

const chipEls = new Map();

function addAgentChip(id) {
  const a = state.agents.get(id);
  el.chips.hidden = false;
  el.feedEmpty.style.display = 'none';
  const chip = document.createElement('button');
  chip.className = 'chip';
  chip.innerHTML =
    `<span>${escapeHtml(a.emoji)}</span><span>${escapeHtml(a.name)}</span>` +
    `<span class="c-dot" style="background:${STATUS_COLORS.idle}"></span>`;
  chip.addEventListener('click', () => {
    state.autoFollow = false;
    updateFollowBtn();
    selectAgent(id);
  });
  el.chips.appendChild(chip);
  chipEls.set(id, chip);
}

function updateChipDot(id) {
  const a = state.agents.get(id);
  const chip = chipEls.get(id);
  if (chip) chip.querySelector('.c-dot').style.background =
    STATUS_COLORS[a.status] || STATUS_COLORS.idle;
}

el.followBtn.addEventListener('click', () => {
  state.autoFollow = !state.autoFollow;
  updateFollowBtn();
});

function updateFollowBtn() {
  el.followBtn.classList.toggle('on', state.autoFollow);
}

function selectAgent(id, opts = {}) {
  if (state.selectedAgent === id) {
    markSelected();
    return;
  }
  flushTyping();
  state.selectedAgent = id;
  markSelected();
  rebuildFeed();
  if (!opts.keepFollow) {
    const chip = chipEls.get(id);
    if (chip) chip.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
  }
}

function markSelected() {
  for (const [id, chip] of chipEls) chip.classList.toggle('selected', id === state.selectedAgent);
  for (const [id, ne] of nodeEls) ne.g.classList.toggle('selected', id === state.selectedAgent);
}

function rebuildFeed() {
  el.feed.innerHTML = '';
  const a = state.agents.get(state.selectedAgent);
  if (!a) return;
  for (const m of a.msgs) el.feed.appendChild(buildMsgEl(m, true));
  scrollFeed(true);
}

function onMsg(ev) {
  if (state.autoFollow && state.selectedAgent !== ev.id) {
    // switch to the emitting agent: render history instantly, type only the new msg
    flushTyping();
    state.selectedAgent = ev.id;
    markSelected();
    el.feed.innerHTML = '';
    const a = state.agents.get(ev.id);
    for (const m of a.msgs.slice(0, -1)) el.feed.appendChild(buildMsgEl(m, true));
    el.feed.appendChild(buildMsgEl(ev, false));
    scrollFeed(true);
    return;
  }
  if (state.selectedAgent === ev.id) {
    el.feed.appendChild(buildMsgEl(ev, false));
    scrollFeed();
  }
}

const TYPE_KINDS = new Set(['thought', 'finding', 'question', 'answer', 'draft']);

function buildMsgEl(m, instant) {
  const kind = TYPE_KINDS.has(m.kind) || m.kind === 'tool_call' || m.kind === 'tool_result'
    ? m.kind : 'thought';
  const div = document.createElement('div');
  div.className = `msg msg-${kind}`;
  const text = String(m.text ?? '');
  const meta = m.meta || {};

  if (kind === 'tool_call') {
    div.innerHTML = `<span class="tc-icon">⚙</span>` +
      (meta.tool ? `<span class="tc-tool">${escapeHtml(meta.tool)}</span>` : '') +
      `<span>${escapeHtml(text)}</span>`;
    return div;
  }
  if (kind === 'tool_result') {
    const lines = text.split('\n');
    const head = lines.slice(0, 2).join('\n');
    const rest = lines.slice(2).join('\n');
    const headSpan = document.createElement('span');
    headSpan.textContent = head;
    div.appendChild(headSpan);
    if (rest) {
      const restSpan = document.createElement('span');
      restSpan.textContent = '\n' + rest;
      restSpan.style.display = 'none';
      div.appendChild(restSpan);
      const btn = document.createElement('button');
      btn.className = 'tr-toggle';
      btn.textContent = `▸ expand (${lines.length - 2} more lines)`;
      btn.addEventListener('click', () => {
        const open = restSpan.style.display !== 'none';
        restSpan.style.display = open ? 'none' : 'inline';
        btn.textContent = open ? `▸ expand (${lines.length - 2} more lines)` : '▾ collapse';
      });
      div.appendChild(btn);
    }
    return div;
  }

  // typed kinds
  const target = document.createElement('span');
  target.className = 'typed-target';
  if (kind === 'finding') {
    const nl = text.indexOf('\n');
    const first = nl === -1 ? text : text.slice(0, nl);
    const restTxt = nl === -1 ? '' : text.slice(nl + 1);
    if (instant) {
      div.innerHTML = `<span class="first-line">${escapeHtml(first)}</span>` +
        (restTxt ? `<br>${escapeHtml(restTxt)}` : '');
    } else {
      target.dataset.firstLineLen = String(first.length);
      div.appendChild(target);
      enqueueTyping(target, text, div);
    }
  } else {
    let prefix = '';
    if (kind === 'question') prefix = '<span class="q-tag">❓ CROSS-EXAM</span>';
    if (kind === 'draft') prefix = '<span class="d-tag">📝 draft</span>';
    div.innerHTML = prefix;
    if (instant) {
      const span = document.createElement('span');
      span.textContent = text;
      div.appendChild(span);
    } else {
      div.appendChild(target);
      enqueueTyping(target, text, div);
    }
  }
  if (meta.to) {
    const mm = document.createElement('div');
    mm.className = 'msg-meta';
    mm.textContent = `→ ${meta.to}`;
    div.appendChild(mm);
  }
  if (meta.final) {
    const mm = document.createElement('div');
    mm.className = 'msg-meta';
    mm.textContent = '◆ final';
    div.appendChild(mm);
  }
  return div;
}

/* ---- typewriter queue (only the visible feed types; flushed on switch) ---- */

const typeQueue = [];
let typeScheduled = false;
const CHARS_PER_FRAME = 4;

function scheduleType() {
  if (!typeScheduled) { typeScheduled = true; requestAnimationFrame(typeTick); }
}

function finishTypedItem(item) {
  applyTypedText(item.target, item.text, item.text.length);
  if (item.caret) item.caret.remove();
}

function applyTypedText(target, text, n) {
  const firstLen = target.dataset.firstLineLen ? parseInt(target.dataset.firstLineLen, 10) : -1;
  const shown = text.slice(0, n);
  if (firstLen >= 0) {
    const f = shown.slice(0, firstLen);
    const r = shown.length > firstLen ? shown.slice(firstLen + 1) : '';
    target.innerHTML = `<span class="first-line">${escapeHtml(f)}</span>` + (r ? `<br>${escapeHtml(r)}` : '');
  } else {
    target.textContent = shown;
  }
}

function enqueueTyping(target, text, container) {
  typeQueue.push({ target, text, n: 0, container });
  scheduleType();
}

function typeTick() {
  typeScheduled = false;
  const item = typeQueue[0];
  if (!item) return;
  if (!item.caret) {
    item.caret = document.createElement('span');
    item.caret.className = 'caret';
    item.container.appendChild(item.caret);
  }
  item.n = Math.min(item.n + CHARS_PER_FRAME, item.text.length);
  applyTypedText(item.target, item.text, item.n);
  scrollFeed();
  if (item.n >= item.text.length) {
    item.caret.remove();
    typeQueue.shift();
  }
  if (typeQueue.length) scheduleType();
}

function flushTyping() {
  while (typeQueue.length) finishTypedItem(typeQueue.shift());
}

function scrollFeed(force) {
  const s = el.feedScroll;
  const nearBottom = s.scrollHeight - s.scrollTop - s.clientHeight < 120;
  if (force || nearBottom) s.scrollTop = s.scrollHeight;
}

/* ============================ Artifacts ============================ */

const artCardEls = new Map();

function upsertArtifactCard(id, isNew) {
  el.artEmpty.style.display = 'none';
  const a = state.artifacts.get(id);
  let card = artCardEls.get(id);
  if (!card) {
    card = document.createElement('div');
    el.artGrid.appendChild(card);
    artCardEls.set(id, card);
  }
  card.className = `art-card k-${escapeHtml(a.kind || 'evidence')}` +
    (a.status ? ` s-${escapeHtml(a.status)}` : '');

  let statusChip = '';
  if (a.kind === 'claim') {
    const st = a.status || 'pending';
    const icon = st === 'verified' ? '✓' : st === 'killed' ? '✗' : '<span class="mini-spin"></span>';
    statusChip = `<span class="art-status ${escapeHtml(st)}">${icon} ${escapeHtml(st)}</span>`;
  }
  const refs = Array.isArray(a.refs) && a.refs.length
    ? `<div class="art-refs">${a.refs.map((r) => `<span class="ref-pill">${escapeHtml(r)}</span>`).join('')}</div>`
    : '';
  card.innerHTML =
    `<div class="art-hd">` +
      `<span class="art-kind">${escapeHtml(a.kind || '')}</span>` +
      `<span class="art-title">${escapeHtml(a.title || '')}</span>` +
      statusChip +
    `</div>` +
    `<div class="art-body md">${renderMd(a.body || '')}</div>` +
    refs;

  if (!isNew) {
    card.classList.remove('flash');
    void card.offsetWidth;
    card.classList.add('flash');
  }
}

function updateArtifactCounters() {
  let claims = 0, verified = 0, killed = 0, pending = 0, evidence = 0;
  for (const a of state.artifacts.values()) {
    if (a.kind === 'claim') {
      claims++;
      if (a.status === 'verified') verified++;
      else if (a.status === 'killed') killed++;
      else pending++;
    } else if (a.kind === 'evidence') evidence++;
  }
  const chips = [];
  if (claims) {
    chips.push(`<span class="cnt-chip">${claims} claims</span>`);
    if (verified) chips.push(`<span class="cnt-chip c-green">${verified} verified</span>`);
    if (killed) chips.push(`<span class="cnt-chip c-red">${killed} killed</span>`);
    if (pending) chips.push(`<span class="cnt-chip">${pending} pending</span>`);
  }
  if (evidence) chips.push(`<span class="cnt-chip c-amber">${evidence} evidence</span>`);
  el.artCounters.innerHTML = chips.join('');
}

/* ============================ Verdict ============================ */

function showVerdict() {
  const v = state.verdict;
  const pct = Math.round(Math.max(0, Math.min(1, v.confidence ?? 0)) * 100);
  el.vTitle.textContent = v.title || 'Verdict';
  el.vBody.innerHTML = renderMd(v.body || '');
  el.confFill.style.width = '0%';
  el.confNum.textContent = '0%';
  el.overlay.classList.add('show');
  // animate bar + count-up
  requestAnimationFrame(() => requestAnimationFrame(() => {
    el.confFill.style.width = pct + '%';
    const t0 = performance.now(), dur = 1300;
    (function cnt(now) {
      const k = Math.min((now - t0) / dur, 1);
      const ease = 1 - Math.pow(1 - k, 3);
      el.confNum.textContent = Math.round(ease * pct) + '%';
      if (k < 1) requestAnimationFrame(cnt);
    })(t0);
  }));
  // pinned banner (visible after dismissal)
  el.vbTitle.textContent = v.title || 'Verdict';
  el.vbConf.textContent = `confidence ${pct}%`;
}

el.vContinue.addEventListener('click', () => {
  el.overlay.classList.remove('show');
  el.vBanner.classList.add('show');
});

/* ============================ SSE client ============================ */

function connect() {
  const es = new EventSource('/events');
  es.onopen = () => el.reconnect.classList.remove('show');
  es.onerror = () => el.reconnect.classList.add('show');
  es.onmessage = (e) => {
    let ev;
    try { ev = JSON.parse(e.data); } catch { return; }
    try { handleEvent(ev); } catch (err) { console.error('handleEvent failed', err, ev); }
  };
}

connect();
