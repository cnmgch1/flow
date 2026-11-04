interface AiRequest {
  baseUrl: string
  apiKey: string
  model: string
  messages: { role: string; content: string }[]
}

export async function streamAi(
  { baseUrl, apiKey, model, messages }: AiRequest,
  onDelta: (text: string) => void,
) {
  const url = new URL(
    (baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '') +
      '/chat/completions',
  )
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error('API URL must be an HTTP(S) base URL')
  }
  let response: Response
  try {
    response = await fetch(url.href, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: model || 'gpt-3.5-turbo',
        messages,
        stream: true,
      }),
      credentials: 'omit',
      cache: 'no-store',
    })
  } catch {
    throw new Error(
      '无法连接 AI 服务，请检查 HTTPS、网络以及服务端是否允许本站跨域访问（CORS）。',
    )
  }
  if (!response.ok)
    throw new Error(`API Error ${response.status}: ${await response.text()}`)
  if (response.headers.get('content-type')?.includes('application/json')) {
    const data = await response.json()
    if (data.error)
      throw new Error(data.error.message || JSON.stringify(data.error))
    onDelta(data.choices?.[0]?.message?.content ?? '')
    return
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('AI 服务未返回响应内容')
  // Keep the loop in a separate function: Next 12's SWC can incorrectly run
  // a finally block on each iteration when lowering async loops to ES5.
  try {
    await readAiStream(reader, onDelta)
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

async function readAiStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onDelta: (text: string) => void,
) {
  const decoder = new TextDecoder()
  let buffer = ''
  let dataLines: string[] = []
  const readEvent = () => {
    const data = dataLines.join('\n')
    dataLines = []
    if (!data || data === '[DONE]') return { done: data === '[DONE]', text: '' }
    const event = JSON.parse(data)
    if (event.error)
      throw new Error(event.error.message || JSON.stringify(event.error))
    return { done: false, text: event.choices?.[0]?.delta?.content ?? '' }
  }
  let doneReading = false
  while (!doneReading) {
    const { value, done } = await reader.read()
    doneReading = done
    buffer += decoder.decode(value, { stream: !done })
    // Flush a final event even if the upstream omitted the trailing newline.
    if (done) buffer += '\n\n'
    let newline: number
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).replace(/\r$/, '')
      buffer = buffer.slice(newline + 1)
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).replace(/^ /, ''))
      } else if (line === '') {
        const event = readEvent()
        if (event.done) {
          doneReading = true
          break
        }
        if (event.text) onDelta(event.text as string)
      }
    }
  }
}
