import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { Box } from '@mui/material';
import { ThemeProvider } from '@mui/material/styles';
import { LandingPage } from './components/LandingPage';
import { WatchLoader } from './components/WatchLoader';
import { lightTheme } from './theme/watchTheme';
import { appBackdropGradient } from './utils/watch';
import { PairDevicePage } from './components/PairDevicePage';
import { withRuntimeBase, withoutRuntimeBase } from './runtimeBase';

const Web = lazy(() => import('./Web'));
const AdminApp = lazy(() => import('./AdminApp'));

const AppShellFallback: React.FC = () => (
  <Box
    sx={{
      minHeight: '100vh',
      background: appBackdropGradient,
      display: 'grid',
      placeItems: 'center',
    }}
  >
    <WatchLoader />
  </Box>
);

const App: React.FC = () => {
  const [currentPath, setCurrentPath] = useState(() => withoutRuntimeBase(window.location.pathname));

  const iosStoreUrl =
    (import.meta.env.VITE_IOS_APP_URL as string | undefined) ??
    'https://apps.apple.com/ru/app/watch-together/id6760732907';
  const playStoreUrl =
    (import.meta.env.VITE_ANDROID_PLAY_URL as string | undefined) ??
    'https://play.google.com/store/apps/details?id=ru.net.watch.tv';
  const ruStoreUrl =
    (import.meta.env.VITE_ANDROID_RUSTORE_URL as string | undefined) ??
    'https://www.rustore.ru/catalog/app/ru.net.watch.tv';

  const isLandingRoute = useMemo(() => currentPath === '/', [currentPath]);
  const isAdminRoute = useMemo(() => currentPath === '/admin', [currentPath]);
  const isPairRoute = useMemo(() => currentPath === '/pair', [currentPath]);

  const pushBrowserUrl = useCallback((nextPath: string) => {
    const target = nextPath || '/join';
    const browserTarget = withRuntimeBase(target);
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (current === browserTarget) return;
    window.history.pushState({}, '', browserTarget);
    setCurrentPath(withoutRuntimeBase(window.location.pathname));
  }, []);

  useEffect(() => {
    const handlePopState = () => {
      setCurrentPath(withoutRuntimeBase(window.location.pathname));
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  return (
    <ThemeProvider theme={lightTheme}>
      {isLandingRoute ? (
        <LandingPage
          iosUrl={iosStoreUrl}
          playStoreUrl={playStoreUrl}
          ruStoreUrl={ruStoreUrl}
          siteUrl={withRuntimeBase('/join')}
          onSiteNavigate={() => pushBrowserUrl('/join')}
        />
      ) : isAdminRoute ? (
        <Suspense fallback={<AppShellFallback />}>
          <AdminApp />
        </Suspense>
      ) : isPairRoute ? (
        <PairDevicePage navigate={pushBrowserUrl} />
      ) : (
        <Suspense fallback={<AppShellFallback />}>
          <Web setCurrentPath={setCurrentPath} />
        </Suspense>
      )}
    </ThemeProvider>
  );
};

export default App;
