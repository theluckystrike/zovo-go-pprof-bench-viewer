# Go pprof & Benchmark Viewer for VS Code

Inspect `.pprof`, `.prof`, `cpu.out`, `mem.out`, `.bench` and `bench*.txt` files locally with zero network calls. Runs 100% offline in Cursor, Windsurf, VSCodium, Trae, and VS Code.

Go CPU, heap and goroutine profiles exported by `go test -cpuprofile`, `runtime/pprof` or `net/http/pprof` arrive either as gzip-compressed protobuf binaries or `go tool pprof -top` text tables, while `go test -bench -benchmem` outputs long columns of `ns/op`, `B/op` and `allocs/op`. This extension decodes binary protobuf pprof files, text pprof tables and Go benchmark logs statically in plain JavaScript without spawning `go tool pprof` or uploading profiles to a cloud service.

![Go pprof & Benchmark Viewer showing parsed hot functions, flat and cumulative cost, allocations and findings](https://github.com/theluckystrike/zovo-go-pprof-bench-viewer/raw/HEAD/images/screenshot.png)

## What it opens

- Go pprof binary protobuf and text profiles (`*.pprof`, `*.prof`, `cpu.out`, `mem.out`).
- Go benchmark results (`*.bench`, `bench*.txt` from `go test -bench=. -benchmem`).

## The free part

- Summary bar shows profile format, function or benchmark count, runtime/GC pressure items and findings.
- Main table lists every profiled function (flat value, flat %, cumulative value, cumulative %) or benchmark run (`ns/op`, `B/op`, `allocs/op`, iterations).
- Hotspots & Benchmarks view ranks the heaviest CPU/memory functions and slowest benchmark cases.
- Runtime & Contention view isolates `runtime.mallocgc`, `runtime.gcBgMarkWorker`, `sync.Mutex`, `reflect` and `cgo` overhead frames.
- Findings view flags hot functions above 25% flat share, heavy GC/allocator pressure, mutex/channel contention, high `allocs/op` or `B/op` benchmarks, reflection/CGO hot paths and leaked local workspace paths.

## The Pro tools, with 1 free try

Pro adds the audit, diff and export steps. Generate a Markdown CPU, allocation and benchmark regression audit for one file or a folder, compare two Go profiles or benchmark logs in Markdown, or export Markdown and CSV reports locally. Your first try of each Pro tool is free. Zovo Pro is USD 19 once, and the team licence is USD 59.

## Why not plain text

Binary `.pprof` files are unreadable without running `go tool pprof`, and raw `go test -bench -benchmem` logs hide allocation hotspots across dozens of sub-benchmarks. A local viewer puts flat/cumulative shares, `ns/op`, `allocs/op`, GC overhead and contention checks on one screen without leaving the editor or sending traces off disk.

## More tools by Zovo

See full docs and install options at [vscode.zovo.one/extensions/zovo-go-pprof-bench-viewer/](https://vscode.zovo.one/extensions/zovo-go-pprof-bench-viewer/), browse Open VSX builds at [vscode.zovo.one/open-vsx/](https://vscode.zovo.one/open-vsx/), check team licensing at [vscode.zovo.one/enterprise/](https://vscode.zovo.one/enterprise/), or view [Zovo Pro](https://vscode.zovo.one/pro/).

## Related Offline Zovo Tools

- [Go Mod & Work Viewer](https://open-vsx.org/extension/zovo/zovo-go-mod-viewer)
- [GoReleaser & GoLint Viewer](https://open-vsx.org/extension/zovo/zovo-goreleaser-golangci-viewer)
- [Flame Graph Viewer](https://open-vsx.org/extension/zovo/zovo-flame-graph)
