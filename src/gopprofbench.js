'use strict';
// Offline parser and auditor for Go pprof profiles (binary protobuf + text top dumps) and go test -bench logs.
const zlib = require('zlib');

function fmtNum(n) {
  return Number(n || 0).toLocaleString('en-US');
}

function fmtPct(part, total) {
  if (!total || total <= 0) return '0.0%';
  return `${((part / total) * 100).toFixed(1)}%`;
}

function readVarint(buf, pos) {
  let val = 0n;
  let shift = 0n;
  let i = pos;
  while (i < buf.length) {
    const b = buf[i++];
    val |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return { val: Number(val), next: i };
    shift += 7n;
    if (shift > 63n) break;
  }
  return { val: 0, next: buf.length };
}

function skipField(buf, pos, wireType) {
  if (wireType === 0) return readVarint(buf, pos).next;
  if (wireType === 1) return Math.min(buf.length, pos + 8);
  if (wireType === 2) {
    const len = readVarint(buf, pos);
    return Math.min(buf.length, len.next + len.val);
  }
  if (wireType === 5) return Math.min(buf.length, pos + 4);
  return buf.length;
}

function parsePackedVarints(buf) {
  const out = [];
  let pos = 0;
  while (pos < buf.length) {
    const v = readVarint(buf, pos);
    out.push(v.val);
    pos = v.next;
  }
  return out;
}

function decodePprofProto(rawBuf, fileName) {
  let buf = rawBuf;
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    buf = zlib.gunzipSync(buf);
  }
  const strings = [];
  const functions = new Map();
  const locations = new Map();
  const samples = [];
  const sampleTypes = [];

  let pos = 0;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    pos = tag.next;
    const field = tag.val >>> 3;
    const wire = tag.val & 7;
    if (wire === 2) {
      const len = readVarint(buf, pos);
      const slice = buf.subarray(len.next, len.next + len.val);
      pos = len.next + len.val;
      if (field === 6) {
        strings.push(slice.toString('utf8'));
      } else if (field === 1) {
        // ValueType { type=1, unit=2 }
        let p = 0; let typeIdx = 0; let unitIdx = 0;
        while (p < slice.length) {
          const t = readVarint(slice, p); p = t.next;
          const f = t.val >>> 3; const w = t.val & 7;
          if (w === 0) {
            const v = readVarint(slice, p); p = v.next;
            if (f === 1) typeIdx = v.val;
            else if (f === 2) unitIdx = v.val;
          } else { p = skipField(slice, p, w); }
        }
        sampleTypes.push({ typeIdx, unitIdx });
      } else if (field === 5) {
        // Function { id=1, name=2, system_name=3, filename=4 }
        let p = 0; let id = 0; let nameIdx = 0; let fileIdx = 0;
        while (p < slice.length) {
          const t = readVarint(slice, p); p = t.next;
          const f = t.val >>> 3; const w = t.val & 7;
          if (w === 0) {
            const v = readVarint(slice, p); p = v.next;
            if (f === 1) id = v.val;
            else if (f === 2) nameIdx = v.val;
            else if (f === 4) fileIdx = v.val;
          } else { p = skipField(slice, p, w); }
        }
        functions.set(id, { nameIdx, fileIdx });
      } else if (field === 4) {
        // Location { id=1, line=4 (message Line { function_id=1, line=2 }) }
        let p = 0; let id = 0; const fnIds = [];
        while (p < slice.length) {
          const t = readVarint(slice, p); p = t.next;
          const f = t.val >>> 3; const w = t.val & 7;
          if (f === 1 && w === 0) {
            const v = readVarint(slice, p); id = v.val; p = v.next;
          } else if (f === 4 && w === 2) {
            const l = readVarint(slice, p);
            const ls = slice.subarray(l.next, l.next + l.val);
            p = l.next + l.val;
            let lp = 0;
            while (lp < ls.length) {
              const lt = readVarint(ls, lp); lp = lt.next;
              const lf = lt.val >>> 3; const lw = lt.val & 7;
              if (lf === 1 && lw === 0) {
                const lv = readVarint(ls, lp); fnIds.push(lv.val); lp = lv.next;
              } else { lp = skipField(ls, lp, lw); }
            }
          } else { p = skipField(slice, p, w); }
        }
        locations.set(id, fnIds);
      } else if (field === 2) {
        // Sample { location_id=1 (packed or repeated), value=2 (packed or repeated) }
        let p = 0; const locIds = []; const values = [];
        while (p < slice.length) {
          const t = readVarint(slice, p); p = t.next;
          const f = t.val >>> 3; const w = t.val & 7;
          if (f === 1 && w === 0) {
            const v = readVarint(slice, p); locIds.push(v.val); p = v.next;
          } else if (f === 1 && w === 2) {
            const l = readVarint(slice, p);
            locIds.push(...parsePackedVarints(slice.subarray(l.next, l.next + l.val)));
            p = l.next + l.val;
          } else if (f === 2 && w === 0) {
            const v = readVarint(slice, p); values.push(v.val); p = v.next;
          } else if (f === 2 && w === 2) {
            const l = readVarint(slice, p);
            values.push(...parsePackedVarints(slice.subarray(l.next, l.next + l.val)));
            p = l.next + l.val;
          } else { p = skipField(slice, p, w); }
        }
        samples.push({ locIds, values });
      }
    } else {
      pos = skipField(buf, pos, wire);
    }
  }

  const unit = sampleTypes.length ? (strings[sampleTypes[0].unitIdx] || 'count') : 'count';
  const metricType = sampleTypes.length ? (strings[sampleTypes[0].typeIdx] || 'samples') : 'samples';
  const agg = new Map();
  let total = 0;

  for (const s of samples) {
    const val = s.values[0] || 0;
    total += val;
    const seen = new Set();
    s.locIds.forEach((locId, idx) => {
      const fnIds = locations.get(locId) || [];
      for (const fnId of fnIds) {
        const fn = functions.get(fnId);
        const name = fn ? (strings[fn.nameIdx] || `fn#${fnId}`) : `loc#${locId}`;
        const file = fn ? (strings[fn.fileIdx] || '') : '';
        if (!agg.has(name)) agg.set(name, { name, file, flat: 0, cum: 0 });
        const rec = agg.get(name);
        if (idx === 0) rec.flat += val;
        if (!seen.has(name)) {
          rec.cum += val;
          seen.add(name);
        }
      }
    });
  }

  const list = [...agg.values()].sort((a, b) => b.flat - a.flat || b.cum - a.cum);
  return buildPprofResult(list, total, `${metricType} (${unit})`, 'Go pprof Protobuf', fileName, samples.length);
}

function isRuntimeOrContention(name) {
  return /^(runtime\.|sync\.|reflect\.|syscall\.|_cgo|runtime\/cgo)/i.test(name || '');
}

function buildPprofResult(items, totalVal, metricLabel, format, fileName, totalLines) {
  const rows = [];
  const findings = [];
  let idx = 0;

  function addFinding(row, severity, rule, message) {
    const f = { severity, rule, scope: row.scope, message, line: row.line, entry: row.name };
    findings.push(f);
    row.findings.push(f);
    if (severity === 'error') row.errorCount += 1;
    else row.warningCount += 1;
    row.risk = row.errorCount > 0 ? 'error' : (row.warningCount > 0 ? 'warning' : 'ok');
    row.security = row.errorCount > 0 ? `${row.errorCount} error(s)` : (row.warningCount > 0 ? `${row.warningCount} warning(s)` : 'OK');
  }

  for (let i = 0; i < items.length; i += 1) {
    const it = items[i];
    const flatPct = it.flatPct != null ? it.flatPct : (totalVal > 0 ? (it.flat / totalVal) * 100 : 0);
    const cumPct = it.cumPct != null ? it.cumPct : (totalVal > 0 ? (it.cum / totalVal) * 100 : 0);
    const isRt = isRuntimeOrContention(it.name);
    const row = {
      index: idx++,
      line: it.line || (i + 1),
      name: it.name,
      scope: isRt ? 'runtime/contention' : 'application',
      kind: isRt ? 'policy' : 'hotspot',
      badge: isRt ? 'runtime' : 'pprof-fn',
      value: `flat ${it.flatStr || fmtNum(it.flat)} (${flatPct.toFixed(1)}%) · cum ${it.cumStr || fmtNum(it.cum)} (${cumPct.toFixed(1)}%)`,
      security: 'OK',
      risk: 'ok',
      errorCount: 0,
      warningCount: 0,
      findings: [],
      raw: it.raw || `${it.name} flat=${it.flat} (${flatPct.toFixed(1)}%) cum=${it.cum} (${cumPct.toFixed(1)}%)`,
      attrs: {
        Function: it.name,
        Scope: isRt ? 'runtime/contention' : 'application',
        Metric: metricLabel,
        'Flat Value': it.flatStr || fmtNum(it.flat),
        'Flat %': `${flatPct.toFixed(1)}%`,
        'Cumulative Value': it.cumStr || fmtNum(it.cum),
        'Cumulative %': `${cumPct.toFixed(1)}%`,
        Source: it.file || 'n/a',
      },
    };

    if (flatPct >= 25) {
      addFinding(row, 'error', 'go-pprof-hot-function', `${it.name} consumes ${flatPct.toFixed(1)}% flat share of ${metricLabel}.`);
    } else if (flatPct >= 15) {
      addFinding(row, 'warning', 'go-pprof-elevated-hotspot', `${it.name} consumes ${flatPct.toFixed(1)}% flat share.`);
    }
    if (/runtime\.(mallocgc|gcBgMarkWorker|gcDrain|scanobject)/i.test(it.name) && flatPct >= 10) {
      addFinding(row, 'error', 'go-pprof-gc-alloc-pressure', `High GC/allocator overhead in ${it.name} (${flatPct.toFixed(1)}% flat).`);
    }
    if (/sync\.\(?\*?(Mutex|RWMutex)|runtime\.semacquire|runtime\.chanrecv|runtime\.chansend/i.test(it.name) && cumPct >= 10) {
      addFinding(row, 'warning', 'go-pprof-lock-contention', `Synchronization contention in ${it.name} (${cumPct.toFixed(1)}% cum).`);
    }
    if (/(^reflect\.|_cgo|runtime\.cgocall)/i.test(it.name) && cumPct >= 5) {
      addFinding(row, 'warning', 'go-pprof-reflect-cgo', `Reflection or CGO hot path detected in ${it.name} (${cumPct.toFixed(1)}% cum).`);
    }
    if (/\/(Users|home)\/[^/\s]+\//i.test(it.file || '')) {
      addFinding(row, 'warning', 'go-pprof-leaked-local-path', `Source path "${it.file}" embeds a local user home directory.`);
    }

    rows.push(row);
  }

  const hotspots = rows.filter((r) => r.kind === 'hotspot');
  const policies = rows.filter((r) => r.kind === 'policy');
  return {
    meta: { format, fileName: fileName || 'cpu.prof', metricLabel, total: totalVal },
    totalLines,
    rows,
    hotspots,
    policies,
    findings,
    stats: {
      rowCount: rows.length,
      hotspotCount: hotspots.length,
      policyCount: policies.length,
      findingErrors: findings.filter((f) => f.severity === 'error').length,
      findingWarnings: findings.filter((f) => f.severity === 'warning').length,
    },
  };
}

function parseBenchLog(text, fileName) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const rows = [];
  const findings = [];
  let idx = 0;
  let pkg = '';

  function addFinding(row, severity, rule, message) {
    const f = { severity, rule, scope: row.scope, message, line: row.line, entry: row.name };
    findings.push(f);
    row.findings.push(f);
    if (severity === 'error') row.errorCount += 1;
    else row.warningCount += 1;
    row.risk = row.errorCount > 0 ? 'error' : (row.warningCount > 0 ? 'warning' : 'ok');
    row.security = row.errorCount > 0 ? `${row.errorCount} error(s)` : (row.warningCount > 0 ? `${row.warningCount} warning(s)` : 'OK');
  }

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();
    const lineNo = i + 1;
    if (!trimmed) continue;

    const pkgM = trimmed.match(/^pkg:\s*(\S+)/);
    if (pkgM) { pkg = pkgM[1]; continue; }

    // BenchmarkFoo-8   100000   12345 ns/op   4096 B/op   42 allocs/op
    const bm = trimmed.match(/^(Benchmark\S+)\s+(\d+)\s+(\d+(?:\.\d+)?)\s+ns\/op(?:\s+(\d+(?:\.\d+)?)\s+B\/op)?(?:\s+(\d+)\s+allocs\/op)?/i);
    if (bm) {
      const name = bm[1];
      const iters = Number(bm[2]) || 0;
      const nsOp = Number(bm[3]) || 0;
      const bOp = bm[4] != null ? Number(bm[4]) : null;
      const allocsOp = bm[5] != null ? Number(bm[5]) : null;
      const highAlloc = (allocsOp != null && allocsOp >= 50) || (bOp != null && bOp >= 65536);

      const parts = [`${fmtNum(nsOp)} ns/op`];
      if (bOp != null) parts.push(`${fmtNum(bOp)} B/op`);
      if (allocsOp != null) parts.push(`${fmtNum(allocsOp)} allocs/op`);
      parts.push(`${fmtNum(iters)} iters`);

      const row = {
        index: idx++,
        line: lineNo,
        name,
        scope: pkg || 'benchmark',
        kind: highAlloc ? 'policy' : 'hotspot',
        badge: highAlloc ? 'high-alloc' : 'benchmark',
        value: parts.join(' · '),
        security: 'OK',
        risk: 'ok',
        errorCount: 0,
        warningCount: 0,
        findings: [],
        raw: trimmed,
        attrs: {
          Benchmark: name,
          Package: pkg || 'n/a',
          Iterations: fmtNum(iters),
          'Latency (ns/op)': fmtNum(nsOp),
          'Memory (B/op)': bOp != null ? fmtNum(bOp) : 'n/a',
          'Allocs (allocs/op)': allocsOp != null ? fmtNum(allocsOp) : 'n/a',
          Line: String(lineNo),
        },
      };

      if (nsOp >= 1_000_000) {
        addFinding(row, 'error', 'go-bench-slow-op', `${name} takes ${(nsOp / 1_000_000).toFixed(2)} ms/op (>= 1 ms/op).`);
      } else if (nsOp >= 100_000) {
        addFinding(row, 'warning', 'go-bench-elevated-latency', `${name} takes ${fmtNum(nsOp)} ns/op (>= 100 us/op).`);
      }
      if (allocsOp != null && allocsOp >= 100) {
        addFinding(row, 'error', 'go-bench-high-allocs', `${name} performs ${fmtNum(allocsOp)} allocs/op; inspect heap escapes.`);
      } else if (allocsOp != null && allocsOp >= 25) {
        addFinding(row, 'warning', 'go-bench-moderate-allocs', `${name} performs ${fmtNum(allocsOp)} allocs/op.`);
      }
      if (bOp != null && bOp >= 65536) {
        addFinding(row, 'warning', 'go-bench-high-bytes', `${name} allocates ${fmtNum(bOp)} B/op (>= 64 KB/op).`);
      }
      rows.push(row);
    }
  }

  const hotspots = rows.filter((r) => r.kind === 'hotspot');
  const policies = rows.filter((r) => r.kind === 'policy');
  return {
    meta: { format: 'Go Benchmark Log', fileName: fileName || 'suite.bench', package: pkg || 'default' },
    totalLines: lines.length,
    rows,
    hotspots,
    policies,
    findings,
    stats: {
      rowCount: rows.length,
      hotspotCount: hotspots.length,
      policyCount: policies.length,
      findingErrors: findings.filter((f) => f.severity === 'error').length,
      findingWarnings: findings.filter((f) => f.severity === 'warning').length,
    },
  };
}

function parsePprofText(text, fileName) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const items = [];
  let metricLabel = 'pprof top';
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const typeM = trimmed.match(/^Type:\s*(.+)$/);
    if (typeM) { metricLabel = typeM[1].trim(); continue; }
    // 1.20s  34.29%  34.29%  1.45s  41.43%  encoding/json.(*decodeState).object
    const m = trimmed.match(/^(\S+)\s+(\d+(?:\.\d+)?)%\s+\d+(?:\.\d+)?%\s+(\S+)\s+(\d+(?:\.\d+)?)%\s+(.+)$/);
    if (m) {
      items.push({
        line: i + 1,
        flatStr: m[1],
        flat: parseFloat(m[1]) || 0,
        flatPct: parseFloat(m[2]) || 0,
        cumStr: m[3],
        cum: parseFloat(m[3]) || 0,
        cumPct: parseFloat(m[4]) || 0,
        name: m[5].trim(),
        raw: trimmed,
      });
    }
  }
  const total = items.reduce((acc, x) => acc + x.flat, 0);
  return buildPprofResult(items, total, metricLabel, 'Go pprof Text Profile', fileName, lines.length);
}

function parseGoPprofBenchFile(input, fileName = 'cpu.prof') {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input || ''), 'utf8');
  if (!buf.length) {
    return {
      meta: { format: 'Empty Go Profile', fileName },
      totalLines: 0,
      rows: [],
      hotspots: [],
      policies: [],
      findings: [],
      stats: { rowCount: 0, hotspotCount: 0, policyCount: 0, findingErrors: 0, findingWarnings: 0 },
    };
  }
  // Check gzip magic header -> binary protobuf pprof
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    return decodePprofProto(buf, fileName);
  }
  const text = buf.toString('utf8');
  if (/^Benchmark\S+\s+\d+\s+\d+(?:\.\d+)?\s+ns\/op/m.test(text) || /\.bench$/i.test(fileName)) {
    return parseBenchLog(text, fileName);
  }
  if (/flat\s+flat%\s+sum%\s+cum\s+cum%/i.test(text) || /^\S+\s+\d+(?:\.\d+)?%\s+\d+(?:\.\d+)?%\s+\S+\s+\d+(?:\.\d+)?%\s+\S+/m.test(text)) {
    return parsePprofText(text, fileName);
  }
  // Fallback: attempt raw protobuf pprof decode
  return decodePprofProto(buf, fileName);
}

function buildAuditMarkdown(entries) {
  const out = ['# Go pprof & Benchmark Audit', ''];
  let totalErrors = 0;
  let totalWarnings = 0;
  for (const e of entries) {
    totalErrors += e.parsed.stats.findingErrors;
    totalWarnings += e.parsed.stats.findingWarnings;
  }
  out.push(`- **Files audited:** ${entries.length}`);
  out.push(`- **Errors:** ${totalErrors}`);
  out.push(`- **Warnings:** ${totalWarnings}`);
  out.push('');
  for (const e of entries) {
    const p = e.parsed;
    out.push(`## ${e.fileName}`);
    out.push(`- Format: ${p.meta.format}`);
    out.push(`- Entries: ${fmtNum(p.stats.rowCount)} (Hotspots/Benchmarks: ${p.stats.hotspotCount}, Runtime/High-Alloc: ${p.stats.policyCount})`);
    out.push(`- Findings: ${p.stats.findingErrors} error(s), ${p.stats.findingWarnings} warning(s)`);
    out.push('');
    if (p.findings.length) {
      out.push('| Severity | Rule | Entry | Line | Message |');
      out.push('| --- | --- | --- | ---: | --- |');
      for (const f of p.findings) {
        out.push(`| ${f.severity} | \`${f.rule}\` | ${String(f.entry).replace(/\|/g, '\\|')} | ${f.line} | ${String(f.message).replace(/\|/g, '\\|')} |`);
      }
      out.push('');
    }
  }
  return out.join('\n');
}

function buildDiffMarkdown(leftName, leftParsed, rightName, rightParsed) {
  const out = [
    '# Go pprof & Benchmark Diff',
    '',
    `- **Baseline:** ${leftName} (${leftParsed.meta.format})`,
    `- **Target:** ${rightName} (${rightParsed.meta.format})`,
    '',
    '| Metric | Baseline | Target | Delta |',
    '| --- | ---: | ---: | ---: |',
    `| Total Entries | ${leftParsed.stats.rowCount} | ${rightParsed.stats.rowCount} | ${rightParsed.stats.rowCount - leftParsed.stats.rowCount} |`,
    `| Hotspots / Benchmarks | ${leftParsed.stats.hotspotCount} | ${rightParsed.stats.hotspotCount} | ${rightParsed.stats.hotspotCount - leftParsed.stats.hotspotCount} |`,
    `| Runtime / High-Alloc | ${leftParsed.stats.policyCount} | ${rightParsed.stats.policyCount} | ${rightParsed.stats.policyCount - leftParsed.stats.policyCount} |`,
    `| Errors | ${leftParsed.stats.findingErrors} | ${rightParsed.stats.findingErrors} | ${rightParsed.stats.findingErrors - leftParsed.stats.findingErrors} |`,
    `| Warnings | ${leftParsed.stats.findingWarnings} | ${rightParsed.stats.findingWarnings} | ${rightParsed.stats.findingWarnings - leftParsed.stats.findingWarnings} |`,
    '',
  ];
  const leftKeys = new Set(leftParsed.rows.map((r) => r.name));
  const rightKeys = new Set(rightParsed.rows.map((r) => r.name));
  const added = [...rightKeys].filter((k) => !leftKeys.has(k));
  const removed = [...leftKeys].filter((k) => !rightKeys.has(k));
  out.push(`## Added Entries (${added.length})`);
  for (const k of added.slice(0, 50)) out.push(`- ${k}`);
  out.push('');
  out.push(`## Removed Entries (${removed.length})`);
  for (const k of removed.slice(0, 50)) out.push(`- ${k}`);
  out.push('');
  return out.join('\n');
}

function buildInventoryMarkdown(parsed, fileName) {
  const out = [
    `# Go Profile Inventory: ${fileName}`,
    '',
    `- **Format:** ${parsed.meta.format}`,
    `- **Entries:** ${parsed.stats.rowCount}`,
    `- **Errors:** ${parsed.stats.findingErrors}`,
    `- **Warnings:** ${parsed.stats.findingWarnings}`,
    '',
    '| Line | Function / Benchmark | Scope | Metrics | Status |',
    '| ---: | --- | --- | --- | --- |',
  ];
  for (const r of parsed.rows) {
    out.push(`| ${r.line} | ${String(r.name).replace(/\|/g, '\\|')} | ${r.scope} | ${String(r.value).replace(/\|/g, '\\|')} | ${r.security} |`);
  }
  out.push('');
  return out.join('\n');
}

function csvEsc(v) {
  const s = String(v == null ? '' : v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function buildInventoryCsv(parsed) {
  const lines = ['line,entry,scope,kind,badge,summary,status,errors,warnings'];
  for (const r of parsed.rows) {
    lines.push([r.line, r.name, r.scope, r.kind, r.badge, r.value, r.security, r.errorCount, r.warningCount].map(csvEsc).join(','));
  }
  return `${lines.join('\n')}\n`;
}

module.exports = {
  parseGoPprofBenchFile,
  decodePprofProto,
  parsePprofText,
  parseBenchLog,
  buildAuditMarkdown,
  buildDiffMarkdown,
  buildInventoryMarkdown,
  buildInventoryCsv,
};
