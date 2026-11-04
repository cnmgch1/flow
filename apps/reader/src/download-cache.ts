import Dexie, { Table } from 'dexie'

import { DownloadCache, DownloadChunk, DownloadSession } from './download'

class TransferDB extends Dexie {
  sessions!: Table<DownloadSession, string>
  chunks!: Table<DownloadChunk, [string, number]>

  constructor() {
    super('flow-downloads')
    this.version(1).stores({
      sessions: 'source',
      chunks: '[source+offset], source',
    })
  }
}

let database: TransferDB | undefined
function getDatabase() {
  if (!database) database = new TransferDB()
  return database
}

export const downloadCache: DownloadCache = {
  session: (source) => getDatabase().sessions.get(source),
  saveSession: (session) => getDatabase().sessions.put(session),
  chunks: (source) =>
    getDatabase().chunks.where('source').equals(source).toArray(),
  saveChunk: (chunk) => getDatabase().chunks.put(chunk),
  clear: (source) => {
    const db = getDatabase()
    return db.transaction('rw', db.sessions, db.chunks, async () => {
      await db.sessions.delete(source)
      await db.chunks.where('source').equals(source).delete()
    })
  },
}
