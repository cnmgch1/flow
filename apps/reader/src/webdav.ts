// WebDAV runs entirely in the browser. The server must permit CORS requests.
export const WEBDAV_CONFIG_KEY = 'webdav-config'

export interface WebDAVConfig {
  url: string
  directory: string
  username: string
  password: string
}

export interface RemoteFile {
  name: string
}

export function getWebDAVConfig(): WebDAVConfig | null {
  if (typeof window === 'undefined') return null
  try {
    const stored = localStorage.getItem(WEBDAV_CONFIG_KEY)
    if (stored) return JSON.parse(stored) as WebDAVConfig

    // Migrate the old server's UTF-8/base64 cookie, including non-ASCII names.
    const cookie = document.cookie
      .split('; ')
      .find((c) => c.startsWith(WEBDAV_CONFIG_KEY + '='))
    if (!cookie) return null
    const raw = atob(
      decodeURIComponent(cookie.slice(WEBDAV_CONFIG_KEY.length + 1)),
    )
    const config = JSON.parse(
      new TextDecoder().decode(Uint8Array.from(raw, (c) => c.charCodeAt(0))),
    ) as WebDAVConfig
    saveWebDAVConfig(config)
    return config
  } catch {
    return null
  }
}

function clearLegacyCookie() {
  document.cookie = `${WEBDAV_CONFIG_KEY}=; Max-Age=0; Path=/; SameSite=Lax`
}

export function saveWebDAVConfig(config: WebDAVConfig) {
  localStorage.setItem(WEBDAV_CONFIG_KEY, JSON.stringify(config))
  clearLegacyCookie()
}

export function disconnectWebDAV() {
  localStorage.removeItem(WEBDAV_CONFIG_KEY)
  clearLegacyCookie()
}

export function buildWebDAVUrl(config: WebDAVConfig, path: string): string {
  const base = new URL(config.url)
  if (
    !['http:', 'https:'].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  ) {
    throw new Error(
      'WebDAV URL must be an HTTP(S) URL without credentials, query or fragment',
    )
  }
  const parts = `${config.directory}/${path}`.split('/').filter(Boolean)
  if (parts.some((part) => part === '.' || part === '..')) {
    throw new Error('Invalid WebDAV path')
  }
  const pathSegments = parts.map(encodeURIComponent).join('/')
  return (
    base.href.replace(/\/+$/, '') +
    '/' +
    pathSegments +
    (pathSegments && path.endsWith('/') ? '/' : '')
  )
}

export async function webdavRequest(
  path: string,
  init: RequestInit = {},
  config = getWebDAVConfig(),
) {
  if (!config) throw new Error('WebDAV is not connected')
  const bytes = new TextEncoder().encode(
    `${config.username}:${config.password}`,
  )
  const authorization =
    'Basic ' + btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''))
  const headers = new Headers(init.headers)
  headers.set('Authorization', authorization)
  try {
    return await fetch(buildWebDAVUrl(config, path), {
      ...init,
      headers,
      credentials: 'omit',
      cache: 'no-store',
    })
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error(
        'Cannot reach WebDAV. Check HTTPS, network and server CORS settings (Authorization, Depth, PROPFIND, MKCOL, GET, PUT, DELETE).',
      )
    }
    throw error
  }
}

async function checkedRequest(
  path: string,
  init: RequestInit,
  config?: WebDAVConfig,
) {
  const response = await webdavRequest(path, init, config)
  if (!response.ok)
    throw new Error(
      `WebDAV ${init.method || 'GET'} failed (${response.status})`,
    )
  return response
}

export async function connectWebDAV(config: WebDAVConfig) {
  const ensureCollection = async (path: string, current = config) => {
    const response = await webdavRequest(
      path,
      {
        method: 'PROPFIND',
        headers: { Depth: '0' },
      },
      current,
    )
    if (response.status === 404) {
      const created = await webdavRequest(path, { method: 'MKCOL' }, current)
      if (!created.ok && created.status !== 405) {
        throw new Error(`Cannot create WebDAV directory (${created.status})`)
      }
    } else if (!response.ok) {
      throw new Error(`WebDAV connection failed (${response.status})`)
    }
  }

  // Check the base endpoint first, then create nested directories in order.
  await ensureCollection('/', { ...config, directory: '' })
  const directories = config.directory.split('/').filter(Boolean)
  for (let i = 1; i <= directories.length; i++) {
    await ensureCollection('/', {
      ...config,
      directory: directories.slice(0, i).join('/'),
    })
  }
  await ensureCollection('/files/')
  saveWebDAVConfig(config)
}

export function parseMultistatus(xml: string): RemoteFile[] {
  const document = new DOMParser().parseFromString(xml, 'application/xml')
  if (
    document.getElementsByTagName('parsererror').length ||
    document.documentElement.localName !== 'multistatus'
  ) {
    throw new Error('Invalid WebDAV directory listing')
  }
  return Array.from(document.getElementsByTagNameNS('*', 'response')).flatMap(
    (response) => {
      if (response.getElementsByTagNameNS('*', 'collection').length) return []
      const href = response
        .getElementsByTagNameNS('*', 'href')[0]
        ?.textContent?.trim()
      if (!href || href.endsWith('/')) return []
      const pathname = new URL(href, 'https://webdav.invalid').pathname
      const name = decodeURIComponent(pathname.split('/').pop() || '')
      return name ? [{ name }] : []
    },
  )
}

export async function listWebDAVFiles(path: string): Promise<RemoteFile[]> {
  const response = await checkedRequest(path.replace(/\/?$/, '/'), {
    method: 'PROPFIND',
    headers: { Depth: '1' },
  })
  return parseMultistatus(await response.text())
}

export const readWebDAVFile = (path: string) => checkedRequest(path, {})
export const writeWebDAVFile = (path: string, body: BodyInit) =>
  checkedRequest(path, { method: 'PUT', body })

export async function deleteWebDAVFiles(paths: string[]) {
  if (!getWebDAVConfig()) return
  await Promise.all(
    paths.map(async (path) => {
      const response = await webdavRequest(path, { method: 'DELETE' })
      if (!response.ok && response.status !== 404) {
        throw new Error(`WebDAV DELETE failed (${response.status})`)
      }
    }),
  )
}
