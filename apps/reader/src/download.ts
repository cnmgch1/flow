export interface DownloadSession {
  source: string
  total: number
  validator: string | null
  chunkSize: number
}

export interface DownloadChunk {
  source: string
  offset: number
  data: Blob
}

export interface DownloadCache {
  session: (source: string) => Promise<DownloadSession | undefined>
  saveSession: (session: DownloadSession) => Promise<unknown>
  chunks: (source: string) => Promise<DownloadChunk[]>
  saveChunk: (chunk: DownloadChunk) => Promise<unknown>
  clear: (source: string) => Promise<unknown>
}

export interface DownloadProgress {
  loaded: number
  total: number
  phase: 'downloading' | 'retrying'
}

export interface DownloadOptions {
  source: string
  request: (init: RequestInit) => Promise<Response>
  cache: DownloadCache
  onProgress?: (progress: DownloadProgress) => void
  signal?: AbortSignal
  chunkSize?: number
  idleTimeoutMs?: number
  retries?: number
  retryDelayMs?: number
}

class HttpError extends Error {
  constructor(public status: number) {
    super(`WebDAV download failed (${status})`)
    Object.setPrototypeOf(this, HttpError.prototype)
  }
}

class FileChangedError extends Error {
  constructor() {
    super(
      'Remote file changed during download; retry to download the new version',
    )
    Object.setPrototypeOf(this, FileChangedError.prototype)
  }
}

const flights = new Map<
  string,
  {
    promise: Promise<Blob>
    listeners: Set<(progress: DownloadProgress) => void>
  }
>()

// A single transfer per remote file, even when React effects run again.
export function downloadResumable(options: DownloadOptions): Promise<Blob> {
  const existing = flights.get(options.source)
  if (existing) {
    if (options.onProgress) existing.listeners.add(options.onProgress)
    return existing.promise
  }
  const listeners = new Set<(progress: DownloadProgress) => void>()
  if (options.onProgress) listeners.add(options.onProgress)
  const promise = runDownload(options, (progress) =>
    listeners.forEach((listener) => listener(progress)),
  ).finally(() => flights.delete(options.source))
  flights.set(options.source, { promise, listeners })
  return promise
}

function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted)
    throw new DOMException('Download cancelled', 'AbortError')
}

function delay(ms: number, signal?: AbortSignal) {
  checkAbort(signal)
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      reject(new DOMException('Download cancelled', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', abort, { once: true })
  })
}

// Keep cleanup outside the read loop for Next 12's async ES5 compiler.
async function readBody(
  response: Response,
  touch: () => void,
  onLoaded: (loaded: number) => void,
  limit?: number,
) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Download returned no response body')
  try {
    return await drainBody(reader, touch, onLoaded, limit)
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

async function drainBody(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  touch: () => void,
  onLoaded: (loaded: number) => void,
  limit?: number,
) {
  const buffers: Uint8Array[] = []
  let loaded = 0
  let done = false
  while (!done) {
    const result = await reader.read()
    done = result.done
    if (result.value) {
      touch()
      loaded += result.value.byteLength
      if (limit !== undefined && loaded > limit) throw new FileChangedError()
      buffers.push(result.value)
      onLoaded(loaded)
    }
  }
  return new Blob(buffers)
}

async function runDownload(
  options: DownloadOptions,
  progress: (value: DownloadProgress) => void,
) {
  const { source, cache, signal } = options
  const chunkSize = options.chunkSize ?? 2 * 1024 * 1024
  const completed = new Map<number, Blob>()
  const receiving = new Map<number, number>()
  let total = 0
  const report = (phase: DownloadProgress['phase'] = 'downloading') =>
    progress({
      loaded:
        [...completed.values()].reduce((sum, blob) => sum + blob.size, 0) +
        [...receiving.values()].reduce((sum, size) => sum + size, 0),
      total,
      phase,
    })

  // The timeout measures idle time, not total download duration.
  const attempt = async (
    init: RequestInit,
    body: boolean,
    onLoaded: (loaded: number) => void = () => {},
  ) => {
    checkAbort(signal)
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let timedOut = false
    const touch = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, options.idleTimeoutMs ?? 30000)
    }
    const abort = () => controller.abort()
    signal?.addEventListener('abort', abort, { once: true })
    touch()
    try {
      const response = await options.request({
        ...init,
        signal: controller.signal,
      })
      if (!response.ok) {
        await response.body?.cancel().catch(() => {})
        throw new HttpError(response.status)
      }
      const data = body
        ? await readBody(
            response,
            touch,
            onLoaded,
            response.status === 206 ? chunkSize : undefined,
          )
        : undefined
      return { response, data }
    } catch (error) {
      if (timedOut)
        throw new Error(
          'Download stalled; completed chunks are saved. Retry to resume.',
        )
      throw error
    } finally {
      clearTimeout(timer!)
      signal?.removeEventListener('abort', abort)
    }
  }

  const retry = async <T>(action: () => Promise<T>): Promise<T> => {
    let result: T | undefined
    let succeeded = false
    for (
      let index = 0;
      index <= (options.retries ?? 3) && !succeeded;
      index++
    ) {
      checkAbort(signal)
      try {
        result = await action()
        succeeded = true
      } catch (error) {
        checkAbort(signal)
        const terminal =
          error instanceof FileChangedError ||
          (error instanceof HttpError &&
            error.status !== 408 &&
            error.status !== 429 &&
            error.status < 500)
        if (terminal || index === (options.retries ?? 3)) throw error
        report('retrying')
        await delay((options.retryDelayMs ?? 1000) * 2 ** index, signal)
      }
    }
    return result as T
  }

  let head: Response | undefined
  try {
    head = (await retry(() => attempt({ method: 'HEAD' }, false))).response
  } catch (error) {
    if (!(error instanceof HttpError) || ![405, 501].includes(error.status))
      throw error
  }
  total = Number(head?.headers.get('Content-Length')) || 0
  if (!Number.isSafeInteger(total) || total < 0) total = 0
  const etag = head?.headers.get('ETag')
  const validator =
    etag && !etag.startsWith('W/')
      ? etag
      : head?.headers.get('Last-Modified') || null
  const session = await cache.session(source)
  if (
    !session ||
    !validator ||
    session.validator !== validator ||
    session.total !== total ||
    session.chunkSize !== chunkSize
  ) {
    await cache.clear(source)
  }
  await cache.saveSession({ source, total, validator, chunkSize })
  if (total) {
    const chunks = await cache.chunks(source)
    for (const chunk of chunks) {
      if (
        chunk.offset >= 0 &&
        chunk.offset % chunkSize === 0 &&
        chunk.offset < total &&
        chunk.data.size === Math.min(chunkSize, total - chunk.offset)
      )
        completed.set(chunk.offset, chunk.data)
    }
  }
  report()

  const wholeFile = async () => {
    const { data, response } = await retry(() =>
      attempt({}, true, (loaded) => {
        receiving.set(0, loaded)
        report()
      }),
    )
    const expected = Number(response.headers.get('Content-Length')) || total
    if (expected && data!.size !== expected)
      throw new Error('Incomplete download; retry to resume')
    await cache.clear(source)
    total = data!.size
    receiving.clear()
    completed.clear()
    completed.set(0, data!)
    report()
    return data!
  }
  if (!total) return wholeFile()

  const offsets: number[] = []
  for (let offset = 0; offset < total; offset += chunkSize) {
    if (!completed.has(offset)) offsets.push(offset)
  }
  let fallback: Blob | undefined
  const readChunk = async (offset: number, first = false) => {
    const end = Math.min(offset + chunkSize, total) - 1
    const headers: Record<string, string> = { Range: `bytes=${offset}-${end}` }
    if (validator) headers['If-Range'] = validator
    const { response, data } = await retry(async () => {
      receiving.delete(offset)
      try {
        const part = await attempt({ headers }, true, (loaded) => {
          receiving.set(offset, loaded)
          report()
        })
        const { response, data } = part
        const changed =
          etag &&
          response.headers.get('ETag') &&
          response.headers.get('ETag') !== etag
        if (changed) throw new FileChangedError()
        if (response.status === 200 && first) {
          if (data!.size !== total)
            throw new Error('Incomplete download; retry to resume')
        } else {
          const range = response.headers
            .get('Content-Range')
            ?.match(/^bytes (\d+)-(\d+)\/(\d+)$/)
          if (
            response.status !== 206 ||
            !range ||
            Number(range[1]) !== offset ||
            Number(range[2]) !== end ||
            Number(range[3]) !== total
          )
            throw new FileChangedError()
          if (data!.size !== end - offset + 1)
            throw new Error('Incomplete download; retry to resume')
        }
        return part
      } catch (error) {
        receiving.delete(offset)
        throw error
      }
    })
    receiving.delete(offset)
    if (response.status === 200 && first) {
      fallback = data
    } else {
      await cache.saveChunk({ source, offset, data: data! })
      completed.set(offset, data!)
    }
    report()
  }

  // Probe range support before scheduling two simultaneous chunk requests.
  if (offsets.length) {
    try {
      await readChunk(offsets.shift()!, true)
    } catch (error) {
      if (error instanceof FileChangedError) await cache.clear(source)
      throw error
    }
  }
  if (fallback) {
    await cache.clear(source)
    completed.clear()
    completed.set(0, fallback)
    report()
    return fallback
  }
  let cursor = 0
  let stopped = false
  const worker = async () => {
    while (!stopped && cursor < offsets.length) {
      const offset = offsets[cursor++]!
      await readChunk(offset).catch((error) => {
        stopped = true
        throw error
      })
    }
  }
  // Wait for both workers to finish before releasing the deduplication lock.
  const results = await Promise.allSettled([worker(), worker()])
  const failed = results.find((result) => result.status === 'rejected') as
    | PromiseRejectedResult
    | undefined
  if (failed) {
    if (failed.reason instanceof FileChangedError) await cache.clear(source)
    throw failed.reason
  }
  const blob = new Blob(
    [...completed].sort((a, b) => a[0] - b[0]).map((entry) => entry[1]),
  )
  if (blob.size !== total)
    throw new Error('Incomplete download; retry to resume')
  report()
  return blob
}
