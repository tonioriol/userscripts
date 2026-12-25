import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  scheduleNotification,
  configureLanguages,
  generateUrlCandidates,
  getBaseDomain,
  fetchAndCheckLanguage,
  replaceLanguageCodes,
  injectPath,
  injectSubdomain,
  injectParams,
  isTargetLanguage,
  tryRedirect,
  urlHasTargetLanguageHint
} from './golocale.user.js'

import { JSDOM } from 'jsdom'
import { franc } from 'franc'
import * as iso from 'iso-639-3'
import { parse } from 'tldts'

configureLanguages(franc, iso, parse)

describe('GoLocale URL Strategies', () => {

  describe('Strategy 1: Replace Language Codes', () => {
    it('should replace /es/ with /ca/', () => {
      expect(replaceLanguageCodes('https://example.com/es/page', 'ca'))
        .toBe('https://example.com/ca/page')
    })

    it('should replace /fr/ with /ca/', () => {
      expect(replaceLanguageCodes('https://example.com/fr/page', 'ca'))
        .toBe('https://example.com/ca/page')
    })

    it('should replace subdomain language codes (es at start)', () => {
      expect(replaceLanguageCodes('https://es.wikipedia.org/wiki/test', 'ca'))
        .toBe('https://ca.wikipedia.org/wiki/test')
    })

    it('should NOT replace when language code follows a dot', () => {
      expect(replaceLanguageCodes('https://subdomain.es.example.org/test', 'ca'))
        .toBe('https://subdomain.es.example.org/test')
    })

    it('should replace multiple language codes', () => {
      expect(replaceLanguageCodes('https://example.com/en/docs/fr/guide', 'ca'))
        .toBe('https://example.com/ca/docs/ca/guide')
    })

    it('should preserve ISO format - replace ISO 639-1 with ISO 639-1', () => {
      expect(replaceLanguageCodes('https://example.com/es/page', 'fr'))
        .toBe('https://example.com/fr/page')
    })

    it('should preserve ISO format - replace ISO 639-2 with ISO 639-2', () => {
      expect(replaceLanguageCodes('https://example.com/spa/page', 'fr'))
        .toBe('https://example.com/fre/page')
    })

    it('should replace language codes in query parameters', () => {
      expect(replaceLanguageCodes('https://site.com/page?lang=es', 'ca'))
        .toBe('https://site.com/page?lang=ca')
    })

    it('preserves hash fragments', () => {
      expect(replaceLanguageCodes('https://site.com/page#section-es', 'ca'))
        .toBe('https://site.com/page#section-es')
    })

    it('should exclude file extensions correctly', () => {
      expect(replaceLanguageCodes('https://site.com/page.html', 'ca'))
        .toBe('https://site.com/page.html')
      expect(replaceLanguageCodes('https://example.com/es/page.php', 'ca'))
        .toBe('https://example.com/ca/page.php')
    })

  })

  describe('Strategy 2: Inject Path', () => {
    it('should inject language at beginning of path', () => {
      const result = injectPath('https://example.com/page', 'ca')
      expect(result).toBe('https://example.com/ca/page')
    })

    it('should handle trailing slash correctly', () => {
      const result = injectPath('https://example.com/page/', 'ca')
      expect(result).toBe('https://example.com/ca/page/')
    })

    it('should preserve query parameters', () => {
      const result = injectPath('https://example.com/page?q=test', 'ca')
      expect(result).toBe('https://example.com/ca/page?q=test')
    })
  })

  describe('Strategy 3: Inject Subdomain', () => {
    it('should add language subdomain', () => {
      expect(injectSubdomain('https://example.com/page', 'ca'))
        .toBe('https://ca.example.com/page')
    })

    it('should work with http', () => {
      expect(injectSubdomain('http://test.org/path', 'ca'))
        .toBe('http://ca.test.org/path')
    })
  })

  describe('Strategy 4: Inject Parameters', () => {
    it('should add all language parameters', () => {
      const result = injectParams('https://example.com/page', 'ca')
      expect(result).toEqual([
        'https://example.com/page?lang=ca',
        'https://example.com/page?ln=ca',
        'https://example.com/page?hl=ca'
      ])
    })

    it('should preserve existing parameters', () => {
      const result = injectParams('https://example.com/page?existing=value', 'ca')
      expect(result).toEqual([
        'https://example.com/page?existing=value&lang=ca',
        'https://example.com/page?existing=value&ln=ca',
        'https://example.com/page?existing=value&hl=ca'
      ])
    })
  })

  describe('isTargetLanguage', () => {
    it('should detect target language from HTML lang attribute', () => {
      const htmlWithLangAttr = '<html lang="ca"><head><title>Test</title></head><body>Content</body></html>'
      expect(isTargetLanguage(htmlWithLangAttr)).toBe(true)
    })

    it('should detect target language from HTML lang attribute with single quotes', () => {
      const htmlWithLangAttr = '<html lang=\'ca\'><head><title>Test</title></head><body>Content</body></html>'
      expect(isTargetLanguage(htmlWithLangAttr)).toBe(true)
    })

    it('should return false for different language in HTML lang attribute', () => {
      const htmlWithDifferentLang = '<html lang="es"><head><title>Test</title></head><body>Content</body></html>'
      expect(isTargetLanguage(htmlWithDifferentLang)).toBe(false)
    })

    it('should detect target language from Catalan text content when no lang attribute', () => {
      // Use actual Catalan text that franc should detect as Catalan
      const htmlWithCatalanContent = '<html><head><title>Pàgina de prova</title></head><body>Aquest és un text en català amb moltes paraules catalanes com ara: govern, llengua, país, cultura, història, literatura, música, art, ciència, tecnologia, educació, universitat, biblioteca, hospital, restaurant, platja, muntanya, riu, mar, sol, lluna, estrella, núvol, pluja, vent, fred, calor, primavera, estiu, tardor, hivern.</body></html>'
      expect(isTargetLanguage(htmlWithCatalanContent)).toBe(true)
    })

    it('should return false for English content without lang attribute', () => {
      const htmlWithEnglishContent = '<html><head><title>English Title</title></head><body>This is English content with many English words like: government, language, country, culture, history, literature, music, art, science, technology, education, university, library, hospital, restaurant, beach, mountain, river, sea, sun, moon, star, cloud, rain, wind, cold, heat, spring, summer, autumn, winter.</body></html>'
      expect(isTargetLanguage(htmlWithEnglishContent)).toBe(false)
    })

    it('should handle malformed HTML gracefully', () => {
      const malformedHtml = '<html><head><title>Test'
      expect(isTargetLanguage(malformedHtml)).toBe(false)
    })
  })

  describe('Generic Language Support', () => {
    it('should work with French as target language', () => {
      // Mock the LANGUAGE_CONFIG for testing
      const originalConfig = global.LANGUAGE_CONFIG
      global.LANGUAGE_CONFIG = { targetLang: "fr", altLang: null }

      expect(replaceLanguageCodes('https://example.com/en/page', 'fr'))
        .toBe('https://example.com/fr/page')

      // Restore original config
      global.LANGUAGE_CONFIG = originalConfig
    })

    it('should work with German as target language', () => {
      expect(replaceLanguageCodes('https://example.com/en/page', 'de'))
        .toBe('https://example.com/de/page')
    })

    it('should work with any ISO language code', () => {
      expect(replaceLanguageCodes('https://example.com/it/page', 'pt'))
        .toBe('https://example.com/pt/page')
    })
  })

  describe('Redirect loop guards', () => {
    const originalGlobals = {}

    beforeEach(() => {
      originalGlobals.location = global.location
      originalGlobals.document = global.document
      originalGlobals.history = global.history
      originalGlobals.fetch = global.fetch
      originalGlobals.GM = global.GM
      originalGlobals.sessionStorage = global.sessionStorage

      global.document = {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        referrer: '',
        documentElement: {
          outerHTML: '<html lang="es"><body>Contenido en español</body></html>'
        },
        querySelector: vi.fn(() => null)
      }
      global.history = { length: 2 }
      global.fetch = vi.fn()
      global.GM = {
        getValue: vi.fn().mockResolvedValue(false),
        setValue: vi.fn().mockResolvedValue(undefined)
      }
      global.sessionStorage = {
        getItem: vi.fn(() => null),
        setItem: vi.fn()
      }
    })

    afterEach(() => {
      for (const [key, value] of Object.entries(originalGlobals)) {
        if (value === undefined) {
          delete global[key]
        } else {
          global[key] = value
        }
      }
    })

    it('should detect preferred-language hints that would otherwise cause nested redirects', () => {
      expect(urlHasTargetLanguageHint('https://example.com/ca/page')).toBe(true)
      expect(urlHasTargetLanguageHint('https://ca.example.com/page')).toBe(true)
      expect(urlHasTargetLanguageHint('https://example.com/page?lang=ca-ES')).toBe(true)
      expect(urlHasTargetLanguageHint('https://example.com/case-study')).toBe(false)
    })

    it('should skip redirect attempts when the current URL already targets the preferred language', async () => {
      global.location = new URL('https://example.com/ca/page')

      await tryRedirect()

      expect(global.fetch).not.toHaveBeenCalled()
      expect(global.GM.setValue).not.toHaveBeenCalled()
    })
  })

})


it.each(['as.com', 'my-site.com', 'es.co.uk', 'es.github.io'])('keeps the site %s in every candidate', host => {
  const url = `https://${host}/es/page?token=en&lang=es#section-es`
  expect(replaceLanguageCodes(url, 'ca')).toBe(`https://${host}/ca/page?token=en&lang=ca#section-es`)
  for (const candidate of generateUrlCandidates(url)) {
    expect([host, `ca.${host}`, `va.${host}`]).toContain(new URL(candidate).hostname)
  }
})

it('separates Stop settings on unrelated UK domains', () => {
  expect(getBaseDomain('bbc.co.uk')).not.toBe(getBaseDomain('itv.co.uk'))
})

it('does not confirm opaque candidates after a failed CORS read', async ({ onTestFinished }) => {
  onTestFinished(() => vi.unstubAllGlobals())
  vi.stubGlobal('fetch', async (_, options) => {
    if (options?.mode === 'no-cors') return { type: 'opaque', status: 0 }
    throw new TypeError('CORS')
  })
  expect(await fetchAndCheckLanguage('https://ca.example.org/')).toBe(false)
})

it('checks untagged pages without page globals', ({ onTestFinished }) => {
  onTestFinished(() => vi.unstubAllGlobals())
  vi.stubGlobal('francDetect', undefined)
  vi.stubGlobal('iso6393To1', undefined)
  expect(isTargetLanguage('<html><body>No language</body></html>')).toBe(false)
})


describe('document navigation', () => {
  const url = 'https://es.example.org/page'
  let page
  beforeEach(() => {
    page = new JSDOM('<html lang="es"><body><input></body></html>', { url }).window
    for (const key of ['document', 'History', 'history', 'sessionStorage']) vi.stubGlobal(key, page[key])
    vi.stubGlobal('window', page)
    vi.stubGlobal('location', new URL(url))
    vi.stubGlobal('GM', { getValue: async () => false, setValue: vi.fn() })
    vi.stubGlobal('fetch', async () => new Response('<html lang="ca"></html>'))
  })
  afterEach(() => {
    page.close()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })
  it('navigates to a confirmed translation on another origin', async () => {
    await tryRedirect()
    expect(location.href).toBe('https://ca.example.org/page')
  })
  it('preserves form input made during a translation check', async () => {
    const original = 'https://es.example.org/es/page'
    location.href = original
    vi.stubGlobal('fetch', async target => {
      if (new URL(target).origin !== location.origin) return new Response('', { status: 404 })
      const field = document.querySelector('input')
      field.value = 'unsaved'
      field.dispatchEvent(new page.Event('input', { bubbles: true }))
      return new Response('<html lang="ca"></html>')
    })
    await tryRedirect()
    expect(document.querySelector('input')?.value).toBe('unsaved')
    expect(location.href).toBe(original)
    expect(GM.setValue).not.toHaveBeenCalled()
  })
  it('shows the Stop action even if load already fired', async () => {
    if (document.readyState !== 'complete') await new Promise(resolve => page.addEventListener('load', resolve))
    vi.useFakeTimers()
    GM.getValue = async () => location.href
    await scheduleNotification()
    expect(document.querySelector('.golocale-action-btn')?.textContent.trim()).toBe('Stop')
  })
})
