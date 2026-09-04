const normalizedBase = (() => {
  const configured = (import.meta.env.BASE_URL || '/').trim();
  const withLeading = configured.startsWith('/') ? configured : `/${configured}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
})();

export const runtimeBasePath = normalizedBase;

export function withRuntimeBase(path: string) {
  if (!path.startsWith('/')) return path;
  if (runtimeBasePath === '/') return path;
  return `${runtimeBasePath.slice(0, -1)}${path}`;
}

export function withoutRuntimeBase(pathname: string) {
  if (runtimeBasePath === '/') return pathname;
  const prefix = runtimeBasePath.slice(0, -1);
  if (pathname === prefix) return '/';
  return pathname.startsWith(`${prefix}/`) ? pathname.slice(prefix.length) || '/' : pathname;
}

export function installRuntimeFetchBase() {
  if (runtimeBasePath === '/') return;
  const original = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === 'string' && (input.startsWith('/api/') || input.startsWith('/auth/'))) {
      return original(withRuntimeBase(input), init);
    }
    if (input instanceof URL && input.origin === window.location.origin && (input.pathname.startsWith('/api/') || input.pathname.startsWith('/auth/'))) {
      const rewritten = new URL(input);
      rewritten.pathname = withRuntimeBase(input.pathname);
      return original(rewritten, init);
    }
    return original(input, init);
  }) as typeof window.fetch;
}
