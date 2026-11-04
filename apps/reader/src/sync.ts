import { saveAs } from 'file-saver'
import JSZip from 'jszip'

import { BookRecord, db } from './db'
import { downloadResumable, DownloadProgress } from './download'
import { downloadCache } from './download-cache'
import {
  buildWebDAVUrl,
  getWebDAVConfig,
  webdavRequest,
  readWebDAVFile,
  writeWebDAVFile,
  deleteWebDAVFiles,
  listWebDAVFiles,
} from './webdav'

interface SerializedBooks {
  version: number
  dbVersion: number
  books: BookRecord[]
}

const VERSION = 1
export const DATA_FILENAME = 'data.json'

function serializeData(books?: BookRecord[]) {
  return JSON.stringify({
    version: VERSION,
    dbVersion: db?.verno,
    books,
  })
}

function deserializeData(text: string) {
  const { version, dbVersion, books } = JSON.parse(text) as SerializedBooks

  if (version < VERSION) {
    // migrate `data.json`
  }
  if (db && dbVersion < db.verno) {
    // migrate `BookRecord`
  }

  return books
}

export async function uploadData(books: BookRecord[]) {
  if (!getWebDAVConfig()) return
  return writeWebDAVFile(`/${DATA_FILENAME}`, serializeData(books))
}

export async function uploadFile(name: string, file: File | Blob) {
  return writeWebDAVFile(`/files/${name}`, file)
}

export function downloadSource(name: string, config = getWebDAVConfig()) {
  if (!config) throw new Error('WebDAV is not connected')
  return JSON.stringify([
    config.username,
    buildWebDAVUrl(config, `/files/${name}`),
  ])
}

export async function downloadFile(
  name: string,
  onProgress?: (progress: DownloadProgress) => void,
  config = getWebDAVConfig(),
): Promise<Blob> {
  return downloadResumable({
    source: downloadSource(name, config),
    request: (init) => webdavRequest(`/files/${name}`, init, config),
    cache: downloadCache,
    onProgress,
  })
}

export function finishDownload(name: string, config = getWebDAVConfig()) {
  return downloadCache.clear(downloadSource(name, config))
}

export async function deleteFiles(names: string[]) {
  return deleteWebDAVFiles(names.map((name) => `/files/${name}`))
}

export const webdavFilesFetcher = (path: string) => {
  if (!getWebDAVConfig()) return Promise.reject()
  return listWebDAVFiles(path)
}

export const webdavBooksFetcher = (path: string) => {
  if (!getWebDAVConfig()) return Promise.reject()
  return readWebDAVFile(path)
    .then((res) => res.text())
    .then(deserializeData)
}

export async function pack() {
  const books = await db?.books.toArray()
  const covers = await db?.covers.toArray()
  const files = await db?.files.toArray()

  const zip = new JSZip()
  zip.file(DATA_FILENAME, serializeData(books))
  zip.file('covers.json', JSON.stringify(covers))

  const folder = zip.folder('files')
  files?.forEach((f) => folder?.file(f.file.name, f.file))

  const date = new Intl.DateTimeFormat('fr-CA').format().replaceAll('-', '')

  return zip.generateAsync({ type: 'blob' }).then((content) => {
    saveAs(content, `flow_backup_${date}.zip`)
  })
}

export async function unpack(file: File) {
  const zip = new JSZip()
  await zip.loadAsync(file)

  const booksJSON = zip.file(DATA_FILENAME)
  const coversJSON = zip.file('covers.json')
  if (!booksJSON || !coversJSON) return

  const books = deserializeData(await booksJSON.async('text'))

  db?.books.bulkPut(books)

  const coversText = await coversJSON.async('text')
  db?.covers.bulkPut(JSON.parse(coversText))

  const folder = zip.folder('files')
  folder?.forEach(async (_, f) => {
    const book = books.find((b) => `files/${b.name}` === f.name)
    if (!book) return

    const data = await f.async('blob')
    const file = new File([data], book.name)
    db?.files.put({ file, id: book.id })
  })
}
