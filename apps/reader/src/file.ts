import { v4 as uuidv4 } from 'uuid'

import ePub, { Book } from '@flow/epubjs'

import { BookRecord, db } from './db'
import { mapExtToMimes } from './mime'
import { unpack } from './sync'

export async function fileToEpub(file: File) {
  const data = await file.arrayBuffer()
  const epub = ePub()
  try {
    // Await open directly: the constructor only emits an event on parse errors,
    // leaving loaded.metadata pending forever for an invalid/truncated EPUB.
    await epub.open(data)
    return epub
  } catch (error) {
    epub.destroy()
    throw error
  }
}

export async function handleFiles(files: Iterable<File>) {
  const books = await db?.books.toArray()
  const newBooks = []

  for (const file of files) {
    console.log(file)

    if (mapExtToMimes['.zip'].includes(file.type)) {
      unpack(file)
      continue
    }

    if (!mapExtToMimes['.epub'].includes(file.type)) {
      console.error(`Unsupported file type: ${file.type}`)
      continue
    }

    let book = books?.find((b) => b.name === file.name)

    if (!book) {
      book = await addBook(file)
    }

    newBooks.push(book)
  }

  return newBooks
}

export async function addBook(file: File) {
  const epub = await fileToEpub(file)
  try {
    await epub.opened
    const metadata = await epub.loaded.metadata
    const book: BookRecord = {
      id: uuidv4(),
      name: file.name || `${metadata.title}.epub`,
      size: file.size,
      metadata,
      createdAt: Date.now(),
      definitions: [],
      annotations: [],
    }
    const cover = await getCover(epub)
    const database = db
    if (!database) throw new Error('Local database is unavailable')
    await database.transaction(
      'rw',
      database.books,
      database.files,
      database.covers,
      async () => {
        await database.books.add(book)
        await database.files.put({ id: book.id, file })
        await database.covers.put({ id: book.id, cover })
      },
    )
    return book
  } finally {
    epub.destroy()
  }
}

export async function addFile(id: string, file: File, epub?: Book) {
  const owned = !epub
  const parsed = epub ?? (await fileToEpub(file))
  try {
    await parsed.opened
    const cover = await getCover(parsed)
    const database = db
    if (!database) throw new Error('Local database is unavailable')
    await database.transaction(
      'rw',
      database.files,
      database.covers,
      async () => {
        await database.files.put({ id, file })
        await database.covers.put({ id, cover })
      },
    )
  } finally {
    if (owned) parsed.destroy()
  }
}

async function getCover(epub: Book) {
  const url = await epub.coverUrl()
  return url ? toDataUrl(url) : null
}

export function readBlob(fn: (reader: FileReader) => void) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener('error', () => reject(reader.error))
    reader.addEventListener('abort', () =>
      reject(new Error('File reading cancelled')),
    )
    reader.addEventListener('load', () => {
      resolve(reader.result as string)
    })
    fn(reader)
  })
}

async function toDataUrl(url: string) {
  const res = await fetch(url)
  const buffer = await res.blob()
  return readBlob((r) => r.readAsDataURL(buffer))
}

export async function fetchBook(url: string) {
  const filename = decodeURIComponent(/\/([^/]*\.epub)$/i.exec(url)?.[1] ?? '')
  const books = await db?.books.toArray()
  const book = books?.find((b) => b.name === filename)

  return (
    book ??
    fetch(url)
      .then((res) => res.blob())
      .then((blob) => addBook(new File([blob], filename)))
  )
}
