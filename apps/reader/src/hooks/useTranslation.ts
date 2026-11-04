import { useCallback } from 'react'

import { useLocale } from '@flow/internal'

import locales from '../../locales'

export function useTranslation(scope?: string) {
  const { locale } = useLocale()

  return useCallback(
    (key: string) => {
      const dictionary = locales[locale] as Record<string, string>
      const fallback = locales['en-US'] as Record<string, string>
      const id = scope ? `${scope}.${key}` : key
      return dictionary[id] ?? fallback[id] ?? key
    },
    [locale, scope],
  )
}
