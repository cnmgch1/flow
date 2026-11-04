import { useLocale } from '@flow/internal'

import en from '../locales/en-US.json'
import ja from '../locales/ja-JP.json'
import zh from '../locales/zh-CN.json'

const dictionaries = { 'en-US': en, 'ja-JP': ja, 'zh-CN': zh }

function lookup(dictionary: unknown, key: string): string | undefined {
  let value = dictionary
  for (const part of key.split('.')) {
    if (!value || typeof value !== 'object') return
    value = (value as Record<string, unknown>)[part]
  }
  return typeof value === 'string' ? value : undefined
}

export default function useTranslation() {
  const { locale } = useLocale()
  return {
    t: (key: string) =>
      lookup(dictionaries[locale], key) ?? lookup(en, key) ?? key,
  }
}
