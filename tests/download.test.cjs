const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')
const { test } = require('node:test')
const vm = require('node:vm')

const ts = require('typescript')
const readerRequire = createRequire(resolve('apps/reader/package.json'))
const source = readFileSync('apps/reader/src/download.ts', 'utf8')

function load(code, name = 'download', require = undefined) {
  const exports = {}
  vm.runInNewContext(
    code ??
      ts.transpileModule(readFileSync(`apps/reader/src/${name}.ts`, 'utf8'), {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2020,
        },
      }).outputText,
    {
      exports,
      require,
      Blob,
      File,
      Response,
      Headers,
      AbortController,
      DOMException,
      setTimeout,
      clearTimeout,
      Uint8Array,
      Error,
    },
  )
  return exports
}

function cacheStore() {
  const sessions = new Map(),
    parts = new Map()
  return {
    session: async (key) => sessions.get(key),
    saveSession: async (value) => sessions.set(value.source, value),
    chunks: async (key) => [...parts.values()].filter((p) => p.source === key),
    saveChunk: async (value) =>
      parts.set(`${value.source}:${value.offset}`, value),
    clear: async (key) => {
      sessions.delete(key)
      for (const [id, value] of parts)
        if (value.source === key) parts.delete(id)
    },
  }
}

function server(bytes, handler) {
  const calls = []
  let etag = '"v1"'
  return {
    calls,
    change: () => {
      etag = '"v2"'
    },
    request: async (init) => {
      const range = new Headers(init.headers).get('Range')
      const match = range?.match(/bytes=(\d+)-(\d+)/)
      const start = Number(match?.[1]),
        end = Number(match?.[2])
      calls.push({ method: init.method ?? 'GET', start, end })
      const custom = await handler?.({ init, start, end, calls })
      if (custom) return custom
      if (init.method === 'HEAD')
        return new Response(null, {
          headers: { 'Content-Length': String(bytes.length), ETag: etag },
        })
      return new Response(bytes.slice(start, end + 1), {
        status: 206,
        headers: {
          'Content-Range': `bytes ${start}-${end}/${bytes.length}`,
          ETag: etag,
          'Content-Length': String(end - start + 1),
        },
      })
    },
  }
}

const bytes = Uint8Array.from({ length: 103 }, (_, i) => i % 251)
function options(server, extra = {}) {
  return {
    source: 'test',
    request: server.request,
    cache: cacheStore(),
    chunkSize: 20,
    idleTimeoutMs: 1000,
    retryDelayMs: 1,
    ...extra,
  }
}
async function equalBytes(blob, expected = bytes) {
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), expected)
}

test('Range downloads are byte exact, deduplicated, and report actual progress', async () => {
  const engine = load(),
    dav = server(bytes),
    progress = [],
    second = []
  const opts = options(dav, { onProgress: (p) => progress.push(p) })
  const first = engine.downloadResumable(opts)
  assert.equal(
    first,
    engine.downloadResumable({ ...opts, onProgress: (p) => second.push(p) }),
  )
  await equalBytes(await first)
  assert.equal(dav.calls.length, 7)
  assert.equal(progress.at(-1).loaded, bytes.length)
  assert.equal(second.at(-1).loaded, bytes.length)
  assert.equal((await opts.cache.chunks('test')).length, 6)
})

test('A broken connection retries only the affected chunk', async () => {
  let broken = false
  const dav = server(bytes, ({ start }) => {
    if (start === 20 && !broken) {
      broken = true
      throw new TypeError('connection reset')
    }
  })
  const progress = []
  await equalBytes(
    await load().downloadResumable(
      options(dav, { onProgress: (p) => progress.push(p) }),
    ),
  )
  assert.equal(dav.calls.filter((c) => c.start === 20).length, 2)
  assert.equal(dav.calls.filter((c) => c.start === 0).length, 1)
  assert.ok(progress.some((p) => p.phase === 'retrying'))
})

test('Failed transfer resumes persisted chunks after module reload', async () => {
  let offline = true
  const dav = server(bytes, ({ start }) => {
    if (offline && start === 20) throw new TypeError('offline')
  })
  const opts = options(dav, { retries: 0 })
  await assert.rejects(load().downloadResumable(opts), /offline/)
  const saved = (await opts.cache.chunks('test')).map((p) => p.offset)
  assert.ok(saved.includes(0))
  offline = false
  dav.calls.length = 0
  await equalBytes(await load().downloadResumable(opts))
  assert.ok(
    dav.calls
      .filter((c) => c.method === 'GET')
      .every((c) => !saved.includes(c.start)),
  )
})

test('Changed ETag discards stale cached data before resuming', async () => {
  const dav = server(bytes),
    opts = options(dav)
  await load().downloadResumable(opts)
  await opts.cache.saveChunk({
    source: 'test',
    offset: 0,
    data: new Blob([new Uint8Array(20)]),
  })
  dav.change()
  dav.calls.length = 0
  await equalBytes(await load().downloadResumable(opts))
  assert.equal(dav.calls.filter((c) => c.method === 'GET').length, 6)
})

test('Invalid Content-Range is rejected and corrupt cache is cleared', async () => {
  const dav = server(bytes, ({ start }) =>
    start === 0
      ? new Response(bytes.slice(0, 20), {
          status: 206,
          headers: { 'Content-Range': 'bytes 1-20/103' },
        })
      : undefined,
  )
  const opts = options(dav)
  await assert.rejects(load().downloadResumable(opts), /changed/)
  assert.equal((await opts.cache.chunks('test')).length, 0)
  assert.equal(await opts.cache.session('test'), undefined)
})

test('Truncated part is retried instead of saving an incomplete book', async () => {
  let truncated = false
  const dav = server(bytes, ({ start, end }) => {
    if (start === 0 && !truncated) {
      truncated = true
      return new Response(bytes.slice(0, 10), {
        status: 206,
        headers: {
          'Content-Range': `bytes ${start}-${end}/${bytes.length}`,
        },
      })
    }
  })
  await equalBytes(await load().downloadResumable(options(dav)))
  assert.equal(dav.calls.filter((c) => c.start === 0).length, 2)
})

test('Idle body aborts with a retryable error and releases the transfer lock', async () => {
  let hung = true
  const dav = server(bytes, ({ init, start }) => {
    if (start === 0 && hung)
      return new Response(
        new ReadableStream({
          start(controller) {
            init.signal.addEventListener('abort', () =>
              controller.error(new DOMException('Aborted', 'AbortError')),
            )
          },
        }),
        { status: 206 },
      )
  })
  const engine = load(),
    opts = options(dav, { retries: 0, idleTimeoutMs: 20 })
  await assert.rejects(engine.downloadResumable(opts), /stalled/)
  hung = false
  await equalBytes(await engine.downloadResumable(opts))
})

test('Slow continuous streams outlive the idle timeout and use at most two connections', async () => {
  let active = 0,
    maximum = 0
  const dav = server(bytes, async ({ init, start, end }) => {
    if (init.method === 'HEAD') return
    active++
    maximum = Math.max(maximum, active)
    const stream = new ReadableStream({
      async start(controller) {
        for (let i = start; i <= end; i += 4) {
          await new Promise((r) => setTimeout(r, 10))
          controller.enqueue(bytes.slice(i, Math.min(i + 4, end + 1)))
        }
        active--
        controller.close()
      },
    })
    return new Response(stream, {
      status: 206,
      headers: { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` },
    })
  })
  await equalBytes(
    await load().downloadResumable(options(dav, { idleTimeoutMs: 40 })),
  )
  assert.equal(maximum, 2)
})

test('Servers ignoring Range or rejecting HEAD retain whole-file compatibility', async () => {
  for (const headUnsupported of [false, true]) {
    const dav = server(bytes, ({ init }) => {
      if (init.method === 'HEAD')
        return headUnsupported ? new Response(null, { status: 405 }) : undefined
      return new Response(bytes, {
        headers: { 'Content-Length': String(bytes.length) },
      })
    })
    await equalBytes(await load().downloadResumable(options(dav)))
    assert.equal(dav.calls.filter((c) => c.method === 'GET').length, 1)
  }
})

test('Authentication failures stop immediately and cancellation does not retry', async () => {
  const dav = server(bytes, () => new Response(null, { status: 401 }))
  await assert.rejects(load().downloadResumable(options(dav)), /401/)
  assert.equal(dav.calls.length, 1)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    load().downloadResumable(options(dav, { signal: controller.signal })),
    /cancelled/,
  )
  assert.equal(dav.calls.length, 1)
})

test('Production Next 12 ES5 compiler preserves ranges, retry and streaming cleanup', async () => {
  const { code } = await readerRequire('next/dist/build/swc').transform(
    source,
    {
      jsc: { parser: { syntax: 'typescript' }, target: 'es5' },
      module: { type: 'commonjs' },
    },
  )
  let broken = false
  const dav = server(bytes, ({ start }) => {
    if (start === 20 && !broken) {
      broken = true
      throw new Error('temporary failure')
    }
  })
  await equalBytes(await load(code).downloadResumable(options(dav)))
  const saved = options(dav, { retries: 0 })
  await equalBytes(await load(code).downloadResumable(saved))
  await equalBytes(await load(code).downloadResumable(saved))
  const failure = server(bytes, () => new Response(null, { status: 403 }))
  await assert.rejects(load(code).downloadResumable(options(failure)), /403/)
  assert.equal(failure.calls.length, 1)
})

test('Download queue deduplicates imports, continues on error and permits manual retry', async () => {
  const imported = [],
    files = new Map()
  let fail = true,
    downloads = 0
  const module = load(
    undefined,
    'transfers',
    (name) =>
      ({
        valtio: { proxy: (x) => x },
        './db': { db: { files: { get: async (id) => files.get(id) } } },
        './file': {
          addFile: async (id, file) => {
            imported.push(id)
            files.set(id, { file })
          },
        },
        './webdav': { getWebDAVConfig: () => ({ username: 'test' }) },
        './sync': {
          downloadFile: async (name, progress) => {
            downloads++
            if (name === 'first' && fail) throw new Error('offline')
            progress({ loaded: 103, total: 103, phase: 'downloading' })
            return new Blob([bytes])
          },
          finishDownload: async () => {},
        },
      }[name]),
  )
  const first = { id: '1', name: 'first', size: 103 },
    second = { id: '2', name: 'second', size: 103 }
  const job = module.ensureDownloaded(first)
  assert.equal(job, module.ensureDownloaded(first))
  const next = module.ensureDownloaded(second)
  assert.equal(await job, false)
  assert.equal(await next, true)
  assert.equal(module.transfers['1'].phase, 'failed')
  assert.equal(module.transfers['2'].phase, 'complete')
  assert.equal(await module.ensureDownloaded(first), false)
  assert.equal(downloads, 2)
  fail = false
  assert.equal(await module.ensureDownloaded(first, true), true)
  assert.deepEqual(imported, ['2', '1'])
  await module.ensureDownloaded(first)
  assert.equal(downloads, 3)
})

test('Invalid EPUB parsing rejects promptly and file/cover writes only happen after successful processing', async () => {
  let invalid = true,
    coverError = false,
    disposed = 0
  const writes = []
  const table = (name) => ({
    put: async () => {
      writes.push(name)
    },
    add: async () => {
      writes.push(name)
    },
  })
  const database = {
    files: table('files'),
    covers: table('covers'),
    books: table('books'),
    transaction: async (...args) => {
      writes.push('transaction')
      await args.at(-1)()
    },
  }
  const fileModule = load(
    undefined,
    'file',
    (name) =>
      ({
        uuid: { v4: () => 'test' },
        '@flow/epubjs': {
          default: () => ({
            open: async () => {
              if (invalid) throw new Error('Invalid EPUB')
            },
            opened: Promise.resolve(),
            loaded: { metadata: Promise.resolve({ title: 'Test' }) },
            coverUrl: async () => {
              if (coverError) throw new Error('Bad cover')
              return null
            },
            destroy: () => {
              disposed++
            },
          }),
        },
        './db': { db: database },
        './mime': {},
        './sync': {},
      }[name]),
  )
  const file = new File([bytes], 'test.epub')
  await assert.rejects(fileModule.addFile('id', file), /Invalid EPUB/)
  assert.deepEqual(writes, [])
  invalid = false
  coverError = true
  await assert.rejects(fileModule.addFile('id', file), /Bad cover/)
  assert.deepEqual(writes, [])
  coverError = false
  await fileModule.addFile('id', file)
  assert.deepEqual(writes, ['transaction', 'files', 'covers'])
  assert.equal(disposed, 3)
})
