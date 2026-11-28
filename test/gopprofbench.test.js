'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const {
  parseGoPprofBenchFile,
  buildAuditMarkdown,
  buildDiffMarkdown,
  buildInventoryMarkdown,
  buildInventoryCsv,
} = require('../src/gopprofbench');
const { GoPprofBenchViewModel } = require('../src/view');
const { editorHtml } = require('../src/html');

test('parses sample text pprof profile with hot functions, GC pressure, lock contention and reflect', () => {
  const buf = fs.readFileSync(path.join(__dirname, '..', 'samples', 'cpu.prof'));
  const parsed = parseGoPprofBenchFile(buf, 'cpu.prof');
  assert.equal(parsed.meta.format, 'Go pprof Text Profile');
  assert.equal(parsed.rows.length, 7);
  assert.ok(parsed.findings.some((f) => f.rule === 'go-pprof-hot-function'));
  assert.ok(parsed.findings.some((f) => f.rule === 'go-pprof-gc-alloc-pressure'));
  assert.ok(parsed.findings.some((f) => f.rule === 'go-pprof-lock-contention'));
  assert.ok(parsed.findings.some((f) => f.rule === 'go-pprof-reflect-cgo'));
});

test('parses sample Go benchmark log with slow op, high allocs and high bytes', () => {
  const buf = fs.readFileSync(path.join(__dirname, '..', 'samples', 'suite.bench'));
  const parsed = parseGoPprofBenchFile(buf, 'suite.bench');
  assert.equal(parsed.meta.format, 'Go Benchmark Log');
  assert.equal(parsed.rows.length, 4);
  assert.ok(parsed.findings.some((f) => f.rule === 'go-bench-slow-op'));
  assert.ok(parsed.findings.some((f) => f.rule === 'go-bench-high-allocs'));
  assert.ok(parsed.findings.some((f) => f.rule === 'go-bench-high-bytes'));
});

test('decodes gzipped binary protobuf pprof profile', () => {
  const encVarint = (n) => {
    const out = [];
    let v = n;
    while (v >= 0x80) { out.push((v & 0x7f) | 0x80); v >>>= 7; }
    out.push(v);
    return Buffer.from(out);
  };
  const fieldBytes = (num, buf) => Buffer.concat([encVarint((num << 3) | 2), encVarint(buf.length), buf]);
  const fieldVarint = (num, v) => Buffer.concat([encVarint((num << 3) | 0), encVarint(v)]);

  const strs = ['', 'cpu', 'nanoseconds', 'runtime.mallocgc', '/Users/alice/go/src/app.go'];
  const strFields = strs.map((s) => fieldBytes(6, Buffer.from(s, 'utf8')));
  const valType = fieldBytes(1, Buffer.concat([fieldVarint(1, 1), fieldVarint(2, 2)]));
  const fnMsg = fieldBytes(5, Buffer.concat([fieldVarint(1, 1), fieldVarint(2, 3), fieldVarint(4, 4)]));
  const lineMsg = fieldBytes(4, fieldVarint(1, 1));
  const locMsg = fieldBytes(4, Buffer.concat([fieldVarint(1, 10), lineMsg]));
  const sampleMsg = fieldBytes(2, Buffer.concat([fieldVarint(1, 10), fieldVarint(2, 5000000)]));
  const proto = Buffer.concat([valType, sampleMsg, locMsg, fnMsg, ...strFields]);
  const gz = zlib.gzipSync(proto);

  const parsed = parseGoPprofBenchFile(gz, 'cpu.pprof');
  assert.equal(parsed.meta.format, 'Go pprof Protobuf');
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].name, 'runtime.mallocgc');
  assert.ok(parsed.findings.some((f) => f.rule === 'go-pprof-gc-alloc-pressure'));
  assert.ok(parsed.findings.some((f) => f.rule === 'go-pprof-leaked-local-path'));
});

test('view model filters and builds reports', () => {
  const prof = parseGoPprofBenchFile(fs.readFileSync(path.join(__dirname, '..', 'samples', 'cpu.prof')), 'cpu.prof');
  const bench = parseGoPprofBenchFile(fs.readFileSync(path.join(__dirname, '..', 'samples', 'suite.bench')), 'suite.bench');
  const vm = new GoPprofBenchViewModel(prof, 'cpu.prof', 512);
  assert.equal(vm.count(), 7);
  assert.ok(vm.setFilter({ kind: 'findings' }) >= 3);
  assert.equal(vm.setFilter({ text: 'mallocgc' }), 1);
  assert.match(buildAuditMarkdown([{ fileName: 'cpu.prof', parsed: prof }]), /Go pprof & Benchmark Audit/);
  assert.match(buildDiffMarkdown('cpu.prof', prof, 'suite.bench', bench), /Go pprof & Benchmark Diff/);
  assert.match(buildInventoryMarkdown(prof, 'cpu.prof'), /Go Profile Inventory/);
  assert.match(buildInventoryCsv(bench), /^line,entry,scope,kind,badge,summary,status,errors,warnings/);
});

test('editorHtml enforces strict CSP with nonce', () => {
  const html = editorHtml({
    cspSource: 'vscode-webview://test',
    script: 'vscode-webview://test/viewer.js',
    styleUri: 'vscode-webview://test/viewer.css',
    title: 'cpu.prof',
    nonce: 'xyz789',
  });
  assert.match(html, /default-src 'none'/);
  assert.match(html, /script-src 'nonce-xyz789'/);
});
