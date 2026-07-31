import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { ThemeProvider } from '@mui/material/styles';
import { LandingPage } from './components/LandingPage';
import { SvgLogo } from './components/SvgLogo';
import { lightTheme } from './theme/watchTheme';
import { appBackdropGradient } from './utils/watch';
import { AccountPage } from './components/AccountPage';
import { PairDevicePage } from './components/PairDevicePage';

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
    <Stack spacing={2} alignItems="center">
      <Box
        sx={{
          display: 'grid',
          placeItems: 'center',
          // animation: 'watchFallbackPulse 1.8s ease-in-out infinite',
          // willChange: 'transform, opacity',
          // '@keyframes watchFallbackPulse': {
          //   '0%, 100%': {
          //     transform: 'translate3d(0, 0, 0) scale(0.985)',
          //     opacity: 0.76,
          //   },
          //   '50%': {
          //     transform: 'translate3d(0, -2px, 0) scale(1)',
          //     opacity: 1,
          //   },
          // },
        }}
      >
        <SvgLogo invert animate simple size={84} />
      </Box>
      <Typography sx={{ color: 'rgba(255,255,255,0.72)' }}>
        Loading Watch...
      </Typography>
    </Stack>
  </Box>
);

const App: React.FC = () => {
  const [currentPath, setCurrentPath] = useState(() => window.location.pathname);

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
  const isAccountRoute = useMemo(() => currentPath === '/account', [currentPath]);
  const isPairRoute = useMemo(() => currentPath === '/pair', [currentPath]);

  const pushBrowserUrl = useCallback((nextPath: string) => {
    const target = nextPath || '/join';
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (current === target) return;
    window.history.pushState({}, '', target);
    setCurrentPath(window.location.pathname);
  }, []);

  useEffect(() => {
    const handlePopState = () => {
      setCurrentPath(window.location.pathname);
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
          siteUrl="/join"
          onSiteNavigate={() => pushBrowserUrl('/join')}
        />
      ) : isAdminRoute ? (
        <Suspense fallback={<AppShellFallback />}>
          <AdminApp />
        </Suspense>
      ) : isAccountRoute ? (
        <AccountPage navigate={pushBrowserUrl} />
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
