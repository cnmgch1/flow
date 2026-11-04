import { proxy } from 'valtio'

import { BookRecord, db } from './db'
import { addFile } from './file'
import { downloadFile, finishDownload } from './sync'
import { getWebDAVConfig } from './webdav'

export interface Transfer {
  phase:
    | 'queued'
    | 'downloading'
    | 'retrying'
    | 'processing'
    | 'failed'
    | 'complete'
  loaded: number
  total: number
  error?: string
}

export const transfers = proxy<Record<string, Transfer>>({})
const jobs = new Map<string, Promise<boolean>>()
let queue = Promise.resolve()

// Keep transfers alive across library renders and continue after a failed book.
export function ensureDownloaded(
  book: BookRecord,
  retry = false,
): Promise<boolean> {
  const existing = jobs.get(book.id)
  if (existing) return existing
  if (transfers[book.id]?.phase === 'failed' && !retry)
    return Promise.resolve(false)
  const config = getWebDAVConfig()
  if (!config) return Promise.resolve(false)
  transfers[book.id] = { phase: 'queued', loaded: 0, total: book.size }
  const job = queue
    .then(async () => {
      try {
        if (!db) throw new Error('Local database is unavailable')
        const local = await db.files.get(book.id)
        if (!local || (book.size && local.file.size !== book.size)) {
          const blob = await downloadFile(
            book.name,
            (progress) => {
              transfers[book.id] = progress
            },
            config,
          )
          transfers[book.id] = {
            phase: 'processing',
            loaded: blob.size,
            total: blob.size,
          }
          await addFile(
            book.id,
            new File([blob], book.name, { type: 'application/epub+zip' }),
          )
          // Cache cleanup is best effort once the file is committed successfully.
          await finishDownload(book.name, config).catch(() => {})
        }
        transfers[book.id] = {
          phase: 'complete',
          loaded: book.size,
          total: book.size,
        }
        return true
      } catch (error) {
        transfers[book.id] = {
          ...transfers[book.id]!,
          phase: 'failed',
          error: error instanceof Error ? error.message : String(error),
        }
        return false
      }
    })
    .finally(() => jobs.delete(book.id))
  jobs.set(book.id, job)
  queue = job.then(() => {})
  return job
}
