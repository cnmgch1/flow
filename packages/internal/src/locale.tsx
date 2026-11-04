import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react'

export const localeNames = {
  'en-US': 'English',
  'zh-CN': '简体中文',
  'ja-JP': '日本語',
} as const

export type Locale = keyof typeof localeNames
const STORAGE_KEY = 'flow-locale'
const isLocale = (value: string | null): value is Locale =>
  value !== null && Object.prototype.hasOwnProperty.call(localeNames, value)

const LocaleContext = createContext({
  locale: 'en-US' as Locale,
  setLocale: (_value: string) => {},
})

export const LocaleProvider: React.FC = ({ children }) => {
  // Use the same initial value for prerendering and hydration.
  const [locale, updateLocale] = useState<Locale>('en-US')

  useEffect(() => {
    let saved: string | null = null
    try {
      saved = localStorage.getItem(STORAGE_KEY)
    } catch {}
    const detected =
      Object.keys(localeNames).find((key) =>
        key.startsWith(navigator.language.split('-')[0] + '-'),
      ) ?? null
    updateLocale(
      isLocale(saved) ? saved : isLocale(detected) ? detected : 'en-US',
    )
  }, [])

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  const setLocale = useCallback((value: string) => {
    if (!isLocale(value)) return
    updateLocale(value)
    try {
      localStorage.setItem(STORAGE_KEY, value)
    } catch {}
  }, [])

  return (
    <LocaleContext.Provider value={{ locale, setLocale }}>
      {children}
    </LocaleContext.Provider>
  )
}

export const useLocale = () => useContext(LocaleContext)
