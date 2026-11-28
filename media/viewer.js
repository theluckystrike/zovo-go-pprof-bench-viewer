/* global acquireVsCodeApi */
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');

  let state = {
    name: '',
    summary: null,
    pageSize: 100,
    page: 0,
    total: 0,
    rows: [],
    selected: null,
    tab: 'items',
    req: 0,
  };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function post(msg) {
    state.req += 1;
    vscode.postMessage({ ...msg, req: state.req });
  }

  function fmtSize(n) {
    if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
    if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${n} B`;
  }

  function renderShell() {
    const s = state.summary;
    const m = s.meta || {};
    const errChip = s.findingErrors > 0 ? `<span class="chip bad"><b>Errors:</b> ${s.findingErrors}</span>` : '<span class="chip"><b>Errors:</b> 0</span>';
    const warnChip = s.findingWarnings > 0 ? `<span class="chip warn"><b>Warnings:</b> ${s.findingWarnings}</span>` : '';

    app.innerHTML = `
      <div class="top">
        <div class="title">
          <span class="name">${esc(state.name)}</span>
          <span class="kind">${esc(m.format)} · ${s.totalLines} lines · ${fmtSize(s.fileSize)} · 100% offline</span>
        </div>
        <div class="summary">
          <span class="chip"><b>Hotspots:</b> ${s.hotspotCount}</span>
          <span class="chip"><b>Runtime/Allocs:</b> ${s.policyCount}</span>
          ${errChip}${warnChip}
        </div>
        <div class="toolbar">
          <input id="q" type="search" placeholder="Filter by Go function, package or benchmark..." />
          <select id="kindFilter">
            <option value="">All items</option>
            <option value="hotspot">Hotspots &amp; Benchmarks</option>
            <option value="policy">Runtime &amp; Contention</option>
            <option value="findings">With Findings</option>
          </select>
          <button id="filterBtn" type="button">Filter</button>
          <span class="sep"></span>
          <div id="protools"></div>
        </div>
        <div class="tabs">
          <button class="tab on" data-tab="items" type="button">All (${s.rowCount})</button>
          <button class="tab" data-tab="hotspots" type="button">Hotspots &amp; Benchmarks (${s.hotspotCount})</button>
          <button class="tab" data-tab="policies" type="button">Runtime &amp; Contention (${s.policyCount})</button>
          <button class="tab" data-tab="findings" type="button">Findings (${(s.findings || []).length})</button>
        </div>
        <div id="hint" class="hint"></div>
      </div>
      <div class="main">
        <div id="leftPane" class="tablewrap"></div>
        <div id="detail" class="detail"><p class="muted">Select a Go pprof function or benchmark run to inspect flat/cum cost, allocations and findings.</p></div>
      </div>
      <div class="pager">
        <button id="prev" type="button">Prev</button>
        <span id="pageInfo"></span>
        <button id="next" type="button">Next</button>
      </div>
    `;

    const q = document.getElementById('q');
    const kSel = document.getElementById('kindFilter');
    const runFilter = () => {
      state.page = 0;
      post({ type: 'filter', filter: { text: q.value, kind: kSel.value } });
    };
    document.getElementById('filterBtn').addEventListener('click', runFilter);
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter') runFilter(); });
    kSel.addEventListener('change', runFilter);

    document.querySelectorAll('.tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab').forEach((b) => b.classList.remove('on'));
        btn.classList.add('on');
        state.tab = btn.dataset.tab;
        renderPane();
      });
    });

    document.getElementById('prev').addEventListener('click', () => {
      if (state.page > 0) { state.page -= 1; loadPage(); }
    });
    document.getElementById('next').addEventListener('click', () => {
      if ((state.page + 1) * state.pageSize < state.total) { state.page += 1; loadPage(); }
    });
  }

  function loadPage() {
    post({ type: 'page', from: state.page * state.pageSize, n: state.pageSize });
  }

  function riskClass(risk) {
    if (risk === 'error') return 'bad';
    if (risk === 'warning') return 'warn-text';
    return 'ok';
  }

  function renderTable(list) {
    const pane = document.getElementById('leftPane');
    if (!list.length) {
      pane.innerHTML = '<p class="muted">No matching Go pprof functions or benchmarks.</p>';
      return;
    }
    const body = list.map((r) => `
      <tr data-idx="${r.index}" class="${state.selected === r.index ? 'sel' : ''}">
        <td class="num">${r.line}</td>
        <td><code>${esc(r.name)}</code></td>
        <td><span class="badge">${esc(r.scope)}</span></td>
        <td>${esc(r.value)}</td>
        <td class="${riskClass(r.risk)}">${esc(r.security)}</td>
      </tr>
    `).join('');
    pane.innerHTML = `
      <table>
        <thead><tr><th>Line</th><th>Function / Benchmark</th><th>Scope</th><th>Metrics</th><th>Status</th></tr></thead>
        <tbody>${body}</tbody>
      </table>
    `;
    pane.querySelectorAll('tbody tr').forEach((tr) => {
      tr.addEventListener('click', () => {
        const idx = Number(tr.dataset.idx);
        state.selected = idx;
        pane.querySelectorAll('tbody tr').forEach((x) => x.classList.toggle('sel', Number(x.dataset.idx) === idx));
        post({ type: 'detail', index: idx });
      });
    });
  }

  function renderFindings(list) {
    const pane = document.getElementById('leftPane');
    if (!list.length) {
      pane.innerHTML = '<p class="muted">No Go hotspot, allocation or contention issues detected.</p>';
      return;
    }
    const body = list.map((f) => `
      <tr>
        <td class="num">${f.line}</td>
        <td class="${f.severity === 'error' ? 'bad' : 'warn-text'}">${esc(f.severity.toUpperCase())}</td>
        <td><code>${esc(f.rule)}</code></td>
        <td>${esc(f.entry)}</td>
        <td>${esc(f.message)}</td>
      </tr>
    `).join('');
    pane.innerHTML = `
      <table>
        <thead><tr><th>Line</th><th>Severity</th><th>Rule</th><th>Entry</th><th>Message</th></tr></thead>
        <tbody>${body}</tbody>
      </table>
    `;
  }

  function renderPane() {
    const s = state.summary || {};
    if (state.tab === 'hotspots') renderTable(s.hotspots || []);
    else if (state.tab === 'policies') renderTable(s.policies || []);
    else if (state.tab === 'findings') renderFindings(s.findings || []);
    else renderTable(state.rows || []);

    const info = document.getElementById('pageInfo');
    const prev = document.getElementById('prev');
    const next = document.getElementById('next');
    if (state.tab === 'items') {
      const from = state.total ? state.page * state.pageSize + 1 : 0;
      const to = Math.min(state.total, (state.page + 1) * state.pageSize);
      info.textContent = `${from}-${to} of ${state.total}`;
      prev.disabled = state.page <= 0;
      next.disabled = to >= state.total;
    } else {
      info.textContent = `Showing ${state.tab}`;
      prev.disabled = true;
      next.disabled = true;
    }
  }

  function renderDetail(d) {
    const box = document.getElementById('detail');
    if (!d) {
      box.innerHTML = '<p class="muted">No detail selected.</p>';
      return;
    }
    const attrs = Object.entries(d.attrs || {}).map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('');
    const flist = (d.findings || []).map((f) => `
      <li class="${f.severity === 'error' ? 'bad' : 'warn-text'}"><b>[${esc(f.severity)}]</b> <code>${esc(f.rule)}</code>: ${esc(f.message)}</li>
    `).join('');
    box.innerHTML = `
      <h3>${esc(d.name)}</h3>
      <table class="kv">${attrs}</table>
      ${flist ? `<h4>Findings</h4><ul class="flist">${flist}</ul>` : ''}
      <h4>Raw Entry</h4>
      <pre>${esc(d.raw)}</pre>
    `;
  }

  window.addEventListener('message', (ev) => {
    const m = ev.data || {};
    if (m.type === 'init') {
      if (m.error) {
        app.innerHTML = `<div class="err"><b>Could not open ${esc(m.name)}:</b> ${esc(m.error)}</div>`;
        return;
      }
      state.name = m.name;
      state.summary = m.summary;
      state.pageSize = m.pageSize || 100;
      state.total = m.total || 0;
      state.rows = m.rows || [];
      renderShell();
      renderPane();
      if (state.rows.length) {
        state.selected = state.rows[0].index;
        post({ type: 'detail', index: state.selected });
      }
    } else if (m.type === 'page') {
      state.total = m.total || 0;
      state.rows = m.rows || [];
      renderPane();
    } else if (m.type === 'detail') {
      renderDetail(m.detail);
    } else if (m.type === 'hint') {
      const h = document.getElementById('hint');
      if (h) h.textContent = m.text || '';
    }
  });

  post({ type: 'ready' });
}());
