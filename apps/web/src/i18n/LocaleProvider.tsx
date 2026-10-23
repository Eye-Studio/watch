import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import english from './en.json';

export type WatchLocale = 'ru' | 'en';
const STORAGE_KEY = 'watch:locale:v1';
const translations = english as Record<string, string>;
const toEnglish = (source: string) => translations[source] ?? source;
const normalizeLocale = (value: string | null | undefined): WatchLocale | null => {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === 'ru' || normalized.startsWith('ru-')) return 'ru';
  if (normalized === 'en' || normalized.startsWith('en-')) return 'en';
  return null;
};

const detectLocale = (): WatchLocale => {
  const stored = normalizeLocale(localStorage.getItem(STORAGE_KEY));
  if (stored) return stored;
  const documentLocale = normalizeLocale(document.documentElement.lang);
  if (documentLocale) return documentLocale;
  return navigator.languages?.some((value) => value.toLowerCase().startsWith('ru')) ? 'ru' : 'en';
};

type LocaleContextValue = { locale: WatchLocale; setLocale: (locale: WatchLocale) => void; t: (source: string) => string };
const LocaleContext = createContext<LocaleContextValue>({ locale: 'en', setLocale: () => undefined, t: (value) => value });

export const useWatchLocale = () => useContext(LocaleContext);

export const LocaleProvider: React.FC<React.PropsWithChildren> = ({ children }) => {
  const [locale, updateLocale] = useState<WatchLocale>(detectLocale);
  const setLocale = useCallback((next: WatchLocale) => {
    const normalized = normalizeLocale(next) ?? 'en';
    localStorage.setItem(STORAGE_KEY, normalized);
    updateLocale(normalized);
  }, []);
  const t = useCallback((source: string) => locale === 'en' ? toEnglish(source) : source, [locale]);
  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dataset.watchLocale = locale;
  }, [locale]);
  useEffect(() => {
    const syncLocale = (next: string | null) => {
      const normalized = normalizeLocale(next);
      if (normalized) updateLocale(normalized);
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) syncLocale(event.newValue);
    };
    const observer = new MutationObserver(() => {
      const next = normalizeLocale(document.documentElement.lang);
      if (next && next !== locale) updateLocale(next);
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
    const handleLanguageChange = () => syncLocale(document.documentElement.lang);
    window.addEventListener('storage', handleStorage);
    window.addEventListener('languagechange', handleLanguageChange);
    return () => {
      observer.disconnect();
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('languagechange', handleLanguageChange);
    };
  }, [locale]);
  const value = useMemo(() => ({ locale, setLocale, t }), [locale, setLocale, t]);
  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
};

const originalText = new WeakMap<Text, string>();
const originalAttributes = new WeakMap<Element, Map<string, string>>();
const translatedAttributes = ['aria-label', 'title', 'placeholder', 'alt'];

export const TranslationBoundary: React.FC<React.PropsWithChildren> = ({ children }) => {
  const { locale, t } = useWatchLocale();
  useEffect(() => {
    let translating = false;
    const shouldReplaceSource = (source: string, current: string) => current !== source && current !== toEnglish(source);
    const shouldPreserveCurrent = (source: string, next: string, current: string) => locale === 'en' && next === source && current.trim().length > 0 && current !== next;
    const translateRoot = (root: Node) => {
      if (translating) return;
      translating = true;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      const nodes: Node[] = [root];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      for (const node of nodes) {
        if (node.nodeType === Node.TEXT_NODE) {
          const textNode = node as Text;
          const current = textNode.data;
          const previousSource = originalText.get(textNode);
          if (!previousSource) {
            originalText.set(textNode, current);
          } else if (locale === 'ru' && shouldReplaceSource(previousSource, current)) {
            originalText.set(textNode, current);
          }
          const source = originalText.get(textNode) ?? current;
          const trimmed = source.trim();
          if (!trimmed) continue;
          const translated = locale === 'en' ? t(trimmed) : trimmed;
          const next = `${source.slice(0, source.indexOf(trimmed))}${translated}${source.slice(source.indexOf(trimmed) + trimmed.length)}`;
          if (shouldPreserveCurrent(source, next, current)) continue;
          if (textNode.data !== next) textNode.data = next;
        } else if (node.nodeType === Node.ELEMENT_NODE) {
          const element = node as Element;
          const originals = originalAttributes.get(element) ?? new Map<string, string>();
          translatedAttributes.forEach((name) => {
            const current = element.getAttribute(name);
            const knownSource = originals.get(name);
            if (current != null && !knownSource) {
              originals.set(name, current);
            } else if (current != null && knownSource && locale === 'ru' && shouldReplaceSource(knownSource, current)) {
              originals.set(name, current);
            }
            const source = originals.get(name);
            if (source) {
              const next = locale === 'en' ? t(source) : source;
              if (shouldPreserveCurrent(source, next, element.getAttribute(name) ?? '')) return;
              if (element.getAttribute(name) !== next) element.setAttribute(name, next);
            }
          });
          originalAttributes.set(element, originals);
        }
      }
      translating = false;
    };
    translateRoot(document.body);
    const observer = new MutationObserver((records) => records.forEach((record) => translateRoot(record.target)));
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: translatedAttributes });
    return () => observer.disconnect();
  }, [locale, t]);
  return <>{children}</>;
};

export const LanguageSwitcher: React.FC = () => {
  const { locale, setLocale } = useWatchLocale();
  const [roomModeActive, setRoomModeActive] = useState(() => document.documentElement.dataset.watchRoomMode === 'active');

  useEffect(() => {
    const syncRoomMode = () => setRoomModeActive(document.documentElement.dataset.watchRoomMode === 'active');
    syncRoomMode();
    const observer = new MutationObserver(syncRoomMode);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-watch-room-mode'] });
    return () => observer.disconnect();
  }, []);

  if (roomModeActive) return null;

  return <div className="watch-language-switcher" role="group" aria-label="Язык интерфейса">
    {(['ru', 'en'] as const).map((value) => <button key={value} type="button" aria-pressed={locale === value} onClick={() => setLocale(value)}>{value.toUpperCase()}</button>)}
  </div>;
};
