const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')
const { test } = require('node:test')
const vm = require('node:vm')

const ts = require('typescript')
const epubRequire = createRequire(resolve('packages/epubjs/package.json'))
const { DOMParser } = epubRequire('@xmldom/xmldom')

function readerConfig(basePath = '') {
  const module = { exports: {} }
  vm.runInNewContext(readFileSync('apps/reader/next.config.js', 'utf8'), {
    module,
    __dirname: resolve('apps/reader'),
    process: {
      env: { NODE_ENV: 'production', NEXT_PUBLIC_BASE_PATH: basePath },
    },
    require: (name) => {
      if (name === 'next-pwa')
        return (options) => (config) => ({ ...config, pwa: options })
      if (name === '@next/bundle-analyzer' || name === 'next-transpile-modules')
        return () => (config) => config
      return require(name)
    },
  })
  return module.exports
}

test('Object storage precache only uses explicit file keys at root and under a prefix', () => {
  for (const prefix of ['', '/sites/flow-reader']) {
    const config = readerConfig(prefix)
    assert.equal(config.basePath, prefix)
    assert.equal(config.pwa.cacheStartUrl, false)
    const entries = config.pwa.additionalManifestEntries
    assert.ok(
      entries.some(
        (entry) => entry.url === `${prefix}/index.html` && entry.revision,
      ),
    )
    assert.ok(entries.some((entry) => entry.url === `${prefix}/manifest.json`))
    assert.ok(
      entries.every(
        (entry) =>
          entry.url.startsWith(prefix + '/') &&
          !entry.url.endsWith('/') &&
          !entry.url.endsWith('/sw.js'),
      ),
    )
    assert.ok(!entries.some((entry) => entry.url === prefix))
  }
})

test('Reader manifest resolves all launch and icon URLs inside the site directory', () => {
  const manifest = JSON.parse(
    readFileSync('apps/reader/public/manifest.json', 'utf8'),
  )
  const base = 'https://example.com/sites/flow-reader/manifest.json'
  for (const relative of [
    manifest.start_url,
    manifest.scope,
    ...manifest.icons.map((icon) => icon.src),
    ...manifest.file_handlers.map((handler) => handler.action),
  ]) {
    assert.ok(
      new URL(relative, base).href.startsWith(
        'https://example.com/sites/flow-reader/',
      ),
    )
  }
  assert.equal(
    new URL(manifest.start_url, base).pathname,
    '/sites/flow-reader/index.html',
  )
})

test('Invalid base paths fail the build before creating public assets', () => {
  for (const prefix of [
    'sites/reader',
    '/sites/reader/',
    '/sites/../reader',
    '//reader',
  ]) {
    assert.throws(() => readerConfig(prefix), /NEXT_PUBLIC_BASE_PATH/)
  }
})

function load(name, overrides = {}, compiledCode) {
  const storage = new Map()
  const document = { cookie: '' }
  const exports = {}
  const context = {
    exports,
    document,
    window: {},
    DOMParser,
    URL,
    Headers,
    Response,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    TypeError,
    btoa,
    atob,
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    ...overrides,
  }
  const code = ts.transpileModule(
    readFileSync(`apps/reader/src/${name}.ts`, 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
      },
    },
  ).outputText
  vm.runInNewContext(compiledCode ?? code, context)
  return { ...exports, storage, document }
}

const config = {
  url: 'https://dav.example/dav/',
  directory: '/书库/flow',
  username: '读者',
  password: '密:码',
}

test('WebDAV encodes names once and keeps paths inside the configured directory', () => {
  const dav = load('webdav')
  const name = '章节 & #100%?.epub'
  assert.equal(
    dav.buildWebDAVUrl(config, `/files/${name}`),
    `https://dav.example/dav/${encodeURIComponent(
      '书库',
    )}/flow/files/${encodeURIComponent(name)}`,
  )
  assert.equal(
    dav.buildWebDAVUrl({ ...config, directory: '' }, '/'),
    'https://dav.example/dav/',
  )
  assert.throws(
    () => dav.buildWebDAVUrl(config, '/../secret'),
    /Invalid WebDAV path/,
  )
  assert.throws(
    () => dav.buildWebDAVUrl({ ...config, url: 'ftp://dav.example' }, '/'),
    /HTTP/,
  )
})

test('WebDAV migrates UTF-8 cookies to local storage and removes credentials on disconnect', () => {
  const dav = load('webdav')
  dav.document.cookie = `webdav-config=${encodeURIComponent(
    Buffer.from(JSON.stringify(config)).toString('base64'),
  )}`
  assert.deepEqual(JSON.parse(JSON.stringify(dav.getWebDAVConfig())), config)
  assert.equal(dav.storage.get('webdav-config'), JSON.stringify(config))
  assert.match(dav.document.cookie, /Max-Age=0/)
  dav.disconnectWebDAV()
  assert.equal(dav.getWebDAVConfig(), null)
})

test('WebDAV connects, creates nested directories, and sends UTF-8 Basic auth directly', async () => {
  const calls = []
  const dav = load('webdav', {
    fetch: async (url, init) => {
      calls.push({ url, ...init })
      return new Response(null, {
        status:
          init.method === 'PROPFIND' && !url.endsWith('/dav/') ? 404 : 201,
      })
    },
  })
  await dav.connectWebDAV(config)
  assert.equal(calls[0].url, 'https://dav.example/dav/')
  assert.equal(calls.filter((c) => c.method === 'MKCOL').length, 3)
  for (const call of calls) {
    assert.equal(
      call.headers.get('Authorization'),
      `Basic ${Buffer.from('读者:密:码').toString('base64')}`,
    )
    assert.equal(call.credentials, 'omit')
    assert.equal(call.cache, 'no-store')
    assert.ok(!call.url.includes('/api/'))
  }
})

test('WebDAV decodes XML entities, namespaces and Unicode, excludes directories', () => {
  const dav = load('webdav')
  const xml = `<d:multistatus xmlns:d="DAV:">
    <d:response><d:href>/dav/files/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>
    <d:response><d:href>/dav/files/%E4%B9%A6%20&amp;%20%23100%25.epub</d:href><d:propstat><d:prop><d:resourcetype/></d:prop></d:propstat></d:response>
  </d:multistatus>`
  assert.equal(
    JSON.stringify(dav.parseMultistatus(xml)),
    JSON.stringify([{ name: '书 & #100%.epub' }]),
  )
  assert.throws(() => dav.parseMultistatus('<html/>'), /Invalid WebDAV/)
})

test('WebDAV failures propagate and failed connections do not save credentials', async () => {
  const dav = load('webdav', {
    fetch: async () => new Response(null, { status: 401 }),
  })
  await assert.rejects(dav.connectWebDAV(config), /401/)
  assert.equal(dav.getWebDAVConfig(), null)
  dav.saveWebDAVConfig(config)
  await assert.rejects(
    dav.writeWebDAVFile('/data.json', '{}'),
    /PUT failed \(401\)/,
  )
  const offline = load('webdav', {
    fetch: async () => {
      throw new TypeError('Failed to fetch')
    },
  })
  await assert.rejects(offline.connectWebDAV(config), /CORS/)
})

test('WebDAV uploads and downloads content, and treats a missing deleted file as success', async () => {
  const calls = []
  const dav = load('webdav', {
    fetch: async (url, init) => {
      calls.push({ url, ...init })
      return init.method === 'DELETE'
        ? new Response(null, { status: 404 })
        : new Response('book content')
    },
  })
  dav.saveWebDAVConfig(config)
  await dav.writeWebDAVFile('/files/a.epub', 'book content')
  assert.equal(calls[0].body, 'book content')
  assert.equal(
    await (await dav.readWebDAVFile('/files/a.epub')).text(),
    'book content',
  )
  await dav.deleteWebDAVFiles(['/files/a.epub'])
  dav.disconnectWebDAV()
  await dav.deleteWebDAVFiles(['/files/a.epub'])
  assert.equal(calls.length, 3)
})

async function collect(ai) {
  let text = ''
  await ai.streamAi(aiRequest, (delta) => {
    text += delta
  })
  return text
}
const aiRequest = {
  baseUrl: 'https://ai.example/v1/',
  apiKey: 'test-key',
  model: 'test-model',
  messages: [{ role: 'user', content: 'hello' }],
}

test('AI preserves fragmented UTF-8 SSE, CRLF, and final events without a newline', async () => {
  const body =
    'data: {"choices":[{"delta":{"content":"你好"}}]}\r\n\r\ndata:{"choices":[{"delta":{"content":" reader"}}]}'
  const bytes = new TextEncoder().encode(body)
  let request
  const ai = load('ai', {
    fetch: async (url, init) => {
      request = { url, ...init }
      return new Response(
        new ReadableStream({
          start(controller) {
            for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
            controller.close()
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    },
  })
  assert.equal(await collect(ai), '你好 reader')
  assert.equal(request.url, 'https://ai.example/v1/chat/completions')
  assert.equal(request.headers.Authorization, 'Bearer test-key')
  assert.equal(JSON.parse(request.body).model, 'test-model')
  assert.equal(JSON.parse(request.body).apiKey, undefined)
  assert.equal(request.cache, 'no-store')
})

test('AI stops on DONE, supports JSON responses, and surfaces API errors', async () => {
  const done = load('ai', {
    fetch: async () => new Response('data: [DONE]\n\ndata: invalid\n\n'),
  })
  assert.equal(await collect(done), '')
  const json = load('ai', {
    fetch: async () =>
      Response.json({ choices: [{ message: { content: 'answer' } }] }),
  })
  assert.equal(await collect(json), 'answer')
  const denied = load('ai', {
    fetch: async () => new Response('denied', { status: 401 }),
  })
  await assert.rejects(collect(denied), /401: denied/)
  const streamError = load('ai', {
    fetch: async () =>
      new Response('data: {"error":{"message":"quota exceeded"}}\n\n'),
  })
  await assert.rejects(collect(streamError), /quota exceeded/)
})

test('Next 12 production compilation keeps the reader open across streamed chunks', async () => {
  const readerRequire = createRequire(resolve('apps/reader/package.json'))
  const swc = readerRequire('next/dist/build/swc')
  const { code } = await swc.transform(
    readFileSync('apps/reader/src/ai.ts', 'utf8'),
    {
      jsc: { parser: { syntax: 'typescript' }, target: 'es5' },
      module: { type: 'commonjs' },
    },
  )
  const ai = load(
    'ai',
    {
      fetch: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  'data: {"choices":[{"delta":{"content":"first"}}]}\n\n',
                ),
              )
              controller.enqueue(
                new TextEncoder().encode(
                  'data: {"choices":[{"delta":{"content":" second"}}]}\n\ndata: [DONE]\n\n',
                ),
              )
              controller.close()
            },
          }),
        ),
    },
    code,
  )
  assert.equal(await collect(ai), 'first second')
})
