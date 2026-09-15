import { useEffect, useRef, useState } from 'react';
import {
  Avatar,
  Box,
  Button,
  Container,
  IconButton,
  Paper,
  Stack,
  Typography,
} from '@mui/material';
import ArrowForwardRoundedIcon from '@mui/icons-material/ArrowForwardRounded';
import EmojiEmotionsRoundedIcon from '@mui/icons-material/EmojiEmotionsRounded';
import FullscreenRoundedIcon from '@mui/icons-material/FullscreenRounded';
import GroupsRoundedIcon from '@mui/icons-material/GroupsRounded';
import MoreHorizRoundedIcon from '@mui/icons-material/MoreHorizRounded';
import PauseRoundedIcon from '@mui/icons-material/PauseRounded';
import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded';
import QrCode2RoundedIcon from '@mui/icons-material/QrCode2Rounded';
import VolumeUpRoundedIcon from '@mui/icons-material/VolumeUpRounded';
import { FeedbackForm } from './FeedbackForm';
import { withRuntimeBase } from '../runtimeBase';

interface LandingPageProps {
  iosUrl?: string;
  playStoreUrl: string;
  ruStoreUrl: string;
  siteUrl: string;
  onSiteNavigate?: () => void;
}

const glass = {
  color: '#f7f8fb',
  bgcolor: 'rgba(13,16,22,.68)',
  border: '1px solid rgba(255,255,255,.11)',
  backdropFilter: 'blur(22px)',
  WebkitBackdropFilter: 'blur(22px)',
  boxShadow: '0 28px 80px rgba(0,0,0,.38)',
};

const landingButtonTypography = {
  fontFamily: 'inherit',
  fontSize: { xs: '.96rem', md: '.985rem' },
  lineHeight: 1.15,
  fontWeight: 720,
  letterSpacing: '-.015em',
  textTransform: 'none',
};

const useReveal = <T extends HTMLElement>() => {
  const ref = useRef<T | null>(null);
  const [visible, setVisible] = useState(() => typeof window === 'undefined'
    || window.matchMedia('(prefers-reduced-motion: reduce)').matches
    || !('IntersectionObserver' in window));

  useEffect(() => {
    const node = ref.current;
    if (!node || visible) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      setVisible(true);
      observer.disconnect();
    }, { rootMargin: '0px 0px -8% 0px', threshold: .12 });
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible]);

  return { ref, visible };
};

const Reveal = ({ children, delay = 0 }: { children: React.ReactNode; delay?: number }) => {
  const { ref, visible } = useReveal<HTMLDivElement>();
  return <Box ref={ref} sx={{ opacity: visible ? 1 : 0, transform: visible ? 'translateY(0)' : 'translateY(22px)', transition: `opacity .75s cubic-bezier(.2,.8,.2,1) ${delay}ms, transform .75s cubic-bezier(.2,.8,.2,1) ${delay}ms`, '@media (prefers-reduced-motion: reduce)': { opacity: 1, transform: 'none', transition: 'none' } }}>{children}</Box>;
};

const featureMotion = {
  transition: 'transform .45s cubic-bezier(.2,.8,.2,1), border-color .3s ease, box-shadow .3s ease',
  '&:hover': {
    transform: 'translateY(-7px)',
    borderColor: 'rgba(255,255,255,.2)',
    boxShadow: '0 34px 90px rgba(0,0,0,.42)',
  },
  '@media (prefers-reduced-motion: reduce)': {
    transition: 'none',
    '&:hover': { transform: 'none' },
  },
};

const FeatureVisual = ({
  image,
  eyebrow,
  title,
  text,
  children,
}: {
  image: string;
  eyebrow: string;
  title: string;
  text: string;
  children?: React.ReactNode;
}) => (
  <Paper
    component="article"
    sx={{
      ...glass,
      ...featureMotion,
      overflow: 'hidden',
      borderRadius: { xs: '20px', md: '24px' },
      backgroundColor: '#11151c',
    }}
  >
    <Box sx={{ position: 'relative', aspectRatio: '16 / 9', backgroundImage: `url(${image})`, backgroundPosition: 'center', backgroundSize: 'cover', '&:after': { content: '""', position: 'absolute', inset: 0, background: 'linear-gradient(180deg,rgba(5,7,10,.04),rgba(5,7,10,.04) 72%,rgba(17,21,28,.42))', pointerEvents: 'none' } }}>
      {children}
    </Box>
    <Box sx={{ minHeight: { md: 190 }, p: { xs: 2.5, sm: 3, lg: 3.4 }, borderTop: '1px solid rgba(255,255,255,.08)', background: 'linear-gradient(145deg,rgba(22,27,35,.98),rgba(12,15,21,.99))' }}>
      <Typography variant="overline" sx={{ color: 'rgba(255,255,255,.58)', fontWeight: 800, letterSpacing: '.15em' }}>{eyebrow}</Typography>
      <Typography component="h3" sx={{ mt: .5, fontSize: { xs: 28, lg: 33 }, lineHeight: 1.05, letterSpacing: '-.045em', fontWeight: 900 }}>{title}</Typography>
      <Typography sx={{ mt: 1.2, maxWidth: 390, color: 'rgba(255,255,255,.62)', lineHeight: 1.55 }}>{text}</Typography>
    </Box>
  </Paper>
);

const BrandLogo = ({ footer = false }: { footer?: boolean }) => (
  <Stack direction="row" alignItems="center" spacing={footer ? 1.15 : 1.35}>
    <Box
      component="img"
      src={withRuntimeBase('/logo-light.svg')}
      alt=""
      aria-hidden="true"
      sx={{
        display: 'block',
        width: footer ? { xs: 48, md: 54 } : { xs: 54, md: 64 },
        height: footer ? { xs: 32, md: 36 } : { xs: 36, md: 43 },
        objectFit: 'contain',
        flex: '0 0 auto',
        filter: 'drop-shadow(0 8px 22px rgba(255,255,255,.11))',
      }}
    />
    <Typography fontSize={footer ? 19 : { xs: 22, md: 24 }} fontWeight={900} letterSpacing="-.04em">Watch</Typography>
  </Stack>
);

const StoreBadges = ({ iosUrl, playStoreUrl, ruStoreUrl, compact = false }: Pick<LandingPageProps, 'iosUrl' | 'playStoreUrl' | 'ruStoreUrl'> & { compact?: boolean }) => {
  const artwork = (url: string) => ({ backgroundImage: `url(${url})`, backgroundPosition: 'center', backgroundRepeat: 'no-repeat', backgroundSize: '100% 100%' });

  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '220px', sm: 'repeat(3, 220px)' }, justifyContent: 'center', alignItems: 'center', gap: { xs: 2, sm: 2.5, md: 3.5 }, width: '100%', mx: 'auto', '& a': { boxSizing: 'border-box', display: 'grid', placeItems: 'center', width: 220, height: { xs: 70, md: compact ? 72 : 76 }, borderRadius: '11px', transition: 'transform .2s ease', '&:hover': { transform: 'translateY(-3px)' }, '&:focus-visible': { outline: '2px solid #fff', outlineOffset: '4px' } }, '@media (prefers-reduced-motion: reduce)': { '& a:hover': { transform: 'none' } } }}>
      {iosUrl && <Box component="a" href={iosUrl} target="_blank" rel="noreferrer" aria-label="Загрузить в App Store" sx={artwork(withRuntimeBase('/landing/app-store-badge.svg'))}/>}
      <Box component="a" href={playStoreUrl} target="_blank" rel="noreferrer" aria-label="Скачать в Google Play" sx={{ p: .65, bgcolor: '#050607', border: '1px solid rgba(255,255,255,.48)', boxShadow: 'inset 0 0 0 1px rgba(0,0,0,.8)', ...artwork(withRuntimeBase('/landing/google-play-badge-tight.png')), backgroundOrigin: 'content-box', backgroundClip: 'content-box' }}/>
      <Box component="a" href={ruStoreUrl} target="_blank" rel="noreferrer" aria-label="Скачать в RuStore" sx={artwork(withRuntimeBase('/landing/rustore-badge.svg'))}/>
    </Box>
  );
};

const FooterLinkGroup = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <Stack spacing={1.1} sx={{ minWidth: 0 }}>
    <Typography variant="caption" sx={{ color: 'rgba(255,255,255,.34)', fontWeight: 800, letterSpacing: '.12em', textTransform: 'uppercase' }}>{title}</Typography>
    {children}
  </Stack>
);

const FooterLink = ({ children, href, onClick }: { children: React.ReactNode; href: string; onClick?: React.MouseEventHandler<HTMLAnchorElement> }) => (
  <Box component="a" href={href} onClick={onClick} sx={{ width: 'fit-content', minHeight: 44, maxWidth: '100%', display: 'inline-flex', alignItems: 'center', color: 'rgba(255,255,255,.66)', fontSize: '1rem', textDecoration: 'none', lineHeight: 1.35, transition: 'color .2s ease', '&:hover': { color: '#fff' }, '&:focus-visible': { color: '#fff', outline: '2px solid rgba(255,255,255,.65)', outlineOffset: 4 } }}>{children}</Box>
);

export const LandingPage = ({ iosUrl, playStoreUrl, ruStoreUrl, siteUrl, onSiteNavigate }: LandingPageProps) => {
  const playerImage = withRuntimeBase('/landing/player-scene-web.avif');
  const heroImage = withRuntimeBase('/landing/hero-web.avif');
  const footerImage = withRuntimeBase('/landing/footer-cinema-web.avif');
  const heroRef = useRef<HTMLDivElement | null>(null);
  const footerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const hero = heroRef.current;
    const footer = footerRef.current;
    if (!hero || !footer || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const progress = Math.min(1, window.scrollY / Math.max(1, hero.offsetHeight));
      hero.style.setProperty('--hero-shift', `${Math.round(progress * 104)}px`);
      hero.style.setProperty('--hero-player-shift', `${Math.round(progress * -38)}px`);
      hero.style.setProperty('--hero-copy-shift', `${Math.round(progress * -13)}px`);
      hero.style.setProperty('--hero-dim', `${Math.max(.3, 1 - progress * .7)}`);
      const footerRect = footer.getBoundingClientRect();
      const footerProgress = Math.max(0, Math.min(1, (window.innerHeight - footerRect.top) / (window.innerHeight + footerRect.height)));
      footer.style.setProperty('--footer-shift', `${Math.round((footerProgress - .5) * 54)}px`);
    };
    const schedule = () => { if (!frame) frame = window.requestAnimationFrame(update); };
    update();
    window.addEventListener('scroll', schedule, { passive: true });
    return () => { window.removeEventListener('scroll', schedule); if (frame) window.cancelAnimationFrame(frame); };
  }, []);

  const openSite = (event: React.MouseEvent<HTMLElement>) => {
    if (!onSiteNavigate) return;
    event.preventDefault();
    onSiteNavigate();
  };

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: '#07090d', color: '#fff', overflow: 'hidden' }}>
      <Box ref={heroRef} sx={{ '--hero-shift': '0px', '--hero-player-shift': '0px', '--hero-copy-shift': '0px', '--hero-dim': 1, position: 'relative', minHeight: { xs: 760, md: 790 }, display: 'flex', flexDirection: 'column', '&:before': { content: '""', position: 'absolute', inset: '-120px 0', bgcolor: '#0d1118', backgroundImage: `linear-gradient(90deg, rgba(5,7,10,.98) 5%, rgba(5,7,10,.72) 48%, rgba(5,7,10,.24)), linear-gradient(0deg,#07090d 0%, transparent 35%), url(${heroImage})`, backgroundPosition: { xs: '72% center', md: 'center' }, backgroundSize: 'cover', backgroundRepeat: 'no-repeat', transform: 'translate3d(0,var(--hero-shift),0) scale(1.075)', opacity: 'var(--hero-dim)', willChange: 'transform,opacity' } }}>
        <Container maxWidth="xl" sx={{ position: 'relative', zIndex: 1 }}>
          <Stack component="header" direction="row" alignItems="center" justifyContent="space-between" sx={{ height: { xs: 78, md: 92 } }}>
            <BrandLogo/>
            <Stack direction="row" spacing={1}>
              <Button component="a" href={siteUrl} onClick={openSite} sx={{ ...landingButtonTypography, color: '#fff', display: { xs: 'none', sm: 'inline-flex' }, fontSize: '.925rem', fontWeight: 680 }}>Войти</Button>
              <Button component="a" href={siteUrl} onClick={openSite} variant="contained" endIcon={<ArrowForwardRoundedIcon/>} sx={{ ...landingButtonTypography, minHeight: 44, color: '#0a0b0e', bgcolor: '#fff', borderRadius: '12px', px: 2.2, fontSize: '.93rem', fontWeight: 730, boxShadow: 'none', '&:hover': { bgcolor: '#e9ebef', boxShadow: 'none' } }}>Смотреть</Button>
            </Stack>
          </Stack>
        </Container>

        <Container maxWidth="xl" sx={{ position: 'relative', zIndex: 1, flex: 1, display: 'flex', alignItems: 'center', pb: { xs: 9, md: 12 } }}>
          <Box sx={{ width: '100%' }}>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'minmax(0, 600px) minmax(360px, 1fr)' }, gap: { xs: 6, md: 8 }, alignItems: 'center' }}>
            <Box sx={{ transform: 'translate3d(0,var(--hero-copy-shift),0)', willChange: 'transform' }}>
              <Typography variant="overline" sx={{ color: 'rgba(255,255,255,.55)', letterSpacing: '.2em', fontWeight: 700 }}>ОДНО КИНО. ОДИН МОМЕНТ.</Typography>
              <Typography component="h1" sx={{ mt: 2, fontSize: { xs: '3.25rem', sm: '4.6rem', lg: '5.4rem' }, fontWeight: 900, lineHeight: .96, letterSpacing: '-.065em', maxWidth: 620 }}>Смотрите вместе.<br/><Box component="span" sx={{ color: 'rgba(255,255,255,.42)' }}>Где угодно.</Box></Typography>
              <Typography sx={{ mt: 3, maxWidth: 550, color: 'rgba(255,255,255,.63)', fontSize: { xs: 17, md: 19 }, lineHeight: 1.65 }}>Создайте комнату, пригласите друзей и смотрите видео синхронно — с реакциями, голосом и живым присутствием.</Typography>
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.3} mt={4} alignItems={{ sm: 'center' }}>
                <Button component="a" href={siteUrl} onClick={openSite} variant="contained" startIcon={<PlayArrowRoundedIcon/>} sx={{ ...landingButtonTypography, minHeight: 52, px: 3, bgcolor: '#fff', color: '#090b0f', borderRadius: '13px', fontWeight: 735, boxShadow: '0 12px 34px rgba(0,0,0,.3)', '&:hover': { bgcolor: '#e9ebef' } }}>Смотреть в браузере</Button>
                <Button href="#apps" sx={{ ...landingButtonTypography, minHeight: 52, px: 2.5, color: '#fff', borderRadius: '13px', fontWeight: 690, '&:hover': { backgroundColor: 'rgba(255,255,255,.06)' } }}>Скачать приложение</Button>
              </Stack>
            </Box>

            <Paper sx={{ ...glass, display: 'block', ml: 'auto', width: 'min(100%, 570px)', borderRadius: { xs: '17px', md: '22px' }, p: { xs: .8, md: 1.2 }, transform: { xs: 'translate3d(0,var(--hero-player-shift),0)', md: 'translate3d(0,var(--hero-player-shift),0) perspective(1100px) rotateY(-3deg) rotateX(1deg)' }, willChange: 'transform' }}>
              <Box sx={{ position: 'relative', aspectRatio: '16/9', overflow: 'hidden', borderRadius: '15px', bgcolor: '#171c24', background: `linear-gradient(0deg,rgba(4,6,9,.68),transparent 62%), url(${playerImage}) center/cover` }}>
                <Stack direction="row" spacing={-.8} sx={{ position: 'absolute', top: 15, right: 15 }}>{['А','М','К'].map((letter, index) => <Avatar key={letter} sx={{ width: 31, height: 31, fontSize: 12, bgcolor: ['#536376','#765c57','#4c675d'][index], border: '2px solid #101318' }}>{letter}</Avatar>)}</Stack>
                <Box sx={{ position: 'absolute', left: { xs: 9, sm: 13 }, right: { xs: 9, sm: 13 }, bottom: { xs: 8, sm: 11 }, px: { xs: 1, sm: 1.35 }, py: { xs: .65, sm: .9 }, borderRadius: { xs: '10px', sm: '13px' }, bgcolor: 'rgba(7,9,13,.62)', border: '1px solid rgba(255,255,255,.12)', backdropFilter: 'blur(14px)' }}>
                  <Stack direction="row" alignItems="center" spacing={{ xs: .7, sm: 1.05 }}><IconButton component="span" aria-hidden="true" tabIndex={-1} sx={{ width: { xs: 29, sm: 34 }, height: { xs: 29, sm: 34 }, color: '#090b0e', bgcolor: '#fff', '&:hover': { bgcolor: '#fff' } }}><PauseRoundedIcon sx={{ fontSize: { xs: 18, sm: 21 } }}/></IconButton><Typography variant="caption" sx={{ display: { xs: 'none', sm: 'block' }, fontFamily: 'monospace', color: 'rgba(255,255,255,.68)' }}>18:24</Typography><Box sx={{ flex: 1, height: 3, bgcolor: 'rgba(255,255,255,.22)', borderRadius: 2 }}><Box sx={{ width: '56%', height: '100%', bgcolor: '#fff', borderRadius: 2 }}/></Box><Typography variant="caption" sx={{ fontFamily: 'monospace' }}>42:18</Typography><FullscreenRoundedIcon sx={{ fontSize: { xs: 17, sm: 20 } }}/></Stack>
                  <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mt: { xs: .55, sm: .8 }, color: 'rgba(255,255,255,.78)' }}><Stack direction="row" spacing={{ xs: .8, sm: 1.2 }}><QrCode2RoundedIcon sx={{ fontSize: { xs: 16, sm: 19 } }}/><GroupsRoundedIcon sx={{ fontSize: { xs: 17, sm: 20 } }}/></Stack><EmojiEmotionsRoundedIcon sx={{ fontSize: { xs: 18, sm: 21 } }}/><Stack direction="row" spacing={{ xs: .8, sm: 1.2 }}><VolumeUpRoundedIcon sx={{ fontSize: { xs: 17, sm: 20 } }}/><MoreHorizRoundedIcon sx={{ fontSize: { xs: 18, sm: 21 } }}/></Stack></Stack>
                </Box>
                <Typography sx={{ position: 'absolute', left: '50%', top: '46%', transform: 'translate(-50%,-50%)', fontSize: 36, filter: 'drop-shadow(0 4px 8px #000)' }}>👏</Typography>
              </Box>
              <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ px: .8, pt: 1.2, pb: .2 }}><Stack direction="row" spacing={1} alignItems="center"><Box sx={{ width: 7, height: 7, borderRadius: '50%', bgcolor: '#72e8a5' }}/><Typography variant="caption" color="rgba(255,255,255,.55)">Синхронизация включена</Typography></Stack><Typography variant="caption" color="rgba(255,255,255,.38)">3 участника</Typography></Stack>
            </Paper>
          </Box>
          <Box data-marketplace-placement="hero" sx={{ width: '100%', mt: { xs: 4, md: 5.5 }, px: { xs: 0, md: 6 } }}>
            <StoreBadges iosUrl={iosUrl} playStoreUrl={playStoreUrl} ruStoreUrl={ruStoreUrl} compact/>
          </Box>
          </Box>
        </Container>
      </Box>

      <Container maxWidth="xl" sx={{ pt: { xs: 8, md: 12 }, pb: { xs: 8, md: 13 } }}>
        <Reveal><Box sx={{ mb: { xs: 4, md: 5.5 }, maxWidth: 760 }}>
          <Typography variant="overline" sx={{ color: 'rgba(255,255,255,.4)', fontWeight: 800, letterSpacing: '.18em' }}>РАССТОЯНИЕ БОЛЬШЕ НЕ МЕШАЕТ</Typography>
          <Typography component="h2" sx={{ mt: 1, fontSize: { xs: 38, sm: 52, md: 62 }, lineHeight: .98, letterSpacing: '-.055em', fontWeight: 900 }}>Один вечер.<br/><Box component="span" sx={{ color: 'rgba(255,255,255,.38)' }}>Ощущение, что все рядом.</Box></Typography>
        </Box></Reveal>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(3,minmax(0,1fr))' }, gap: { xs: 2, md: 2.2 } }}>
          <Reveal><FeatureVisual image={withRuntimeBase('/landing/sync-no-timeline.png')} eyebrow="ОДИН ТАЙМЛАЙН" title="Всегда синхронно" text="Пауза, перемотка и продолжение происходят одновременно у всех участников."/></Reveal>
          <Reveal delay={80}><FeatureVisual image={withRuntimeBase('/landing/people-web.avif')} eyebrow="ЖИВОЕ ПРИСУТСТВИЕ" title="Люди рядом" text="Голос, видео и реакции превращают обычный просмотр в живой вечер с друзьями."/></Reveal>
          <Reveal delay={160}><FeatureVisual image={withRuntimeBase('/landing/qr-web.avif')} eyebrow="БЕЗ ПАРОЛЕЙ" title="Один QR — любой экран" text="Телефон, браузер, планшет или телевизор подключаются к комнате за одно движение."/></Reveal>
        </Box>
      </Container>

      <Container maxWidth="xl" sx={{ pt: { xs: 8, md: 12 }, pb: { xs: 2, md: 4 } }}>
        <Reveal>
          <Typography variant="overline" sx={{ color: 'rgba(255,255,255,.42)', fontWeight: 800, letterSpacing: '.2em' }}>WATCH — ВИДЕОПЛЕЕР ДЛЯ СОВМЕСТНОГО ПРОСМОТРА</Typography>
          <Typography component="p" sx={{ mt: 1.5, maxWidth: 1080, fontSize: { xs: 42, sm: 62, md: 82 }, lineHeight: .98, letterSpacing: '-.06em', fontWeight: 900 }}>Одно кино.<br/><Box component="span" sx={{ color: 'rgba(255,255,255,.4)' }}>Один момент. Где угодно.</Box></Typography>
        </Reveal>
      </Container>

      <Container maxWidth="xl" sx={{ pt: { xs: 5, md: 7 }, pb: { xs: 5, md: 8 } }}>
        <Reveal>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(3,minmax(0,1fr))' }, gap: { xs: 2, md: 2.2 } }}>
            {[
              { image: withRuntimeBase('/landing/devices/projector-web.avif'), eyebrow: 'БОЛЬШОЙ ЭКРАН', title: 'На проекторе', text: 'Домашний кинозал — с общей паузой, реакциями и голосом.' },
              { image: withRuntimeBase('/landing/devices/car-web.avif'), eyebrow: 'В ДОРОГЕ И НА СТОЯНКЕ', title: 'В автомобиле', text: 'Продолжайте просмотр на экране машины, когда это безопасно.' },
              { image: withRuntimeBase('/landing/devices/screens-web.avif'), eyebrow: 'ЛЮБОЕ УСТРОЙСТВО', title: 'ТВ, ПК и мобильные', text: 'Телевизор, компьютер, планшет и телефон остаются в одном моменте.' },
            ].map((item) => <Paper key={item.title} component="article" sx={{ ...glass, overflow: 'hidden', borderRadius: { xs: '18px', md: '22px' }, bgcolor: '#11151c' }}>
              <Box component="img" src={item.image} alt="" loading="lazy" decoding="async" width="960" height="600" sx={{ display: 'block', width: '100%', aspectRatio: '8 / 5', objectFit: 'cover' }}/>
              <Box sx={{ p: { xs: 2.25, sm: 2.6 } }}><Typography variant="overline" sx={{ color: 'rgba(255,255,255,.45)', fontWeight: 800, letterSpacing: '.15em' }}>{item.eyebrow}</Typography><Typography component="h3" sx={{ mt: .35, fontSize: { xs: 27, lg: 31 }, lineHeight: 1.05, letterSpacing: '-.04em', fontWeight: 900 }}>{item.title}</Typography><Typography sx={{ mt: 1, color: 'rgba(255,255,255,.58)', lineHeight: 1.55 }}>{item.text}</Typography></Box>
            </Paper>)}
          </Box>
        </Reveal>
      </Container>

      <Container id="apps" maxWidth="xl" sx={{ pt: { xs: 4, md: 6 }, pb: { xs: 9, md: 14 } }}>
        <Reveal>
        <Paper sx={{ ...glass, borderRadius: { xs: '20px', md: '24px' }, p: { xs: 3, md: 5 }, background: 'radial-gradient(circle at 90% 20%,rgba(98,120,150,.2),transparent 32%),rgba(13,16,22,.68)' }}>
          <Stack direction={{ xs: 'column', lg: 'row' }} justifyContent="space-between" alignItems={{ lg: 'center' }} spacing={4}>
            <Box sx={{ maxWidth: 520 }}><Typography variant="h4" fontWeight={900} letterSpacing="-.04em">Watch всегда с вами</Typography><Typography color="rgba(255,255,255,.52)" mt={1.2} lineHeight={1.65}>Начните на телефоне, продолжите на телевизоре. Все устройства связаны одним профилем.</Typography></Box>
            <Box data-marketplace-placement="apps" sx={{ width: '100%', maxWidth: 760 }}><StoreBadges iosUrl={iosUrl} playStoreUrl={playStoreUrl} ruStoreUrl={ruStoreUrl}/></Box>
          </Stack>
        </Paper>
        </Reveal>
      </Container>

      <Container id="feedback" maxWidth="lg" sx={{ pb: { xs: 9, md: 14 } }}>
        <Reveal>
          <Paper sx={{ ...glass, borderRadius: { xs: '20px', md: '24px' }, p: { xs: 3, md: 5.5 }, background: 'linear-gradient(145deg,rgba(24,28,36,.92),rgba(10,12,17,.9))' }}>
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '.72fr 1.28fr' }, gap: { xs: 4, md: 7 } }}>
              <Box><Typography variant="overline" sx={{ color: 'rgba(255,255,255,.45)', fontWeight: 800, letterSpacing: '.17em' }}>ОБРАТНАЯ СВЯЗЬ</Typography><Typography component="h2" sx={{ mt: 1, fontSize: { xs: 38, md: 52 }, lineHeight: .98, letterSpacing: '-.055em', fontWeight: 900 }}>Есть идея<br/>или проблема?</Typography><Typography sx={{ mt: 2, color: 'rgba(255,255,255,.55)', lineHeight: 1.65 }}>Опишите ситуацию или поделитесь предложением. Мы внимательно рассматриваем каждое обращение и используем обратную связь, чтобы делать Watch лучше.</Typography></Box>
              <FeedbackForm/>
            </Box>
          </Paper>
        </Reveal>
      </Container>

      <Box component="footer" ref={footerRef} sx={{ '--footer-shift': '0px', position: 'relative', overflow: 'hidden', isolation: 'isolate', borderTop: '1px solid rgba(255,255,255,.1)', bgcolor: '#050608', '&:before': { content: '""', position: 'absolute', zIndex: 0, inset: '-70px 0', backgroundImage: `linear-gradient(90deg,rgba(3,5,8,.58),rgba(3,5,8,.34) 48%,rgba(3,5,8,.5)),linear-gradient(0deg,rgba(3,5,8,.62),rgba(3,5,8,.08)),url(${footerImage})`, backgroundSize: 'cover', backgroundPosition: 'center 58%', filter: 'saturate(.92) contrast(1.06)', transform: 'translate3d(0,var(--footer-shift),0) scale(1.06)', willChange: 'transform', pointerEvents: 'none' }, '@media (prefers-reduced-motion: reduce)': { '&:before': { transform: 'scale(1.06)', willChange: 'auto' } } }}>
        <Container maxWidth="xl" sx={{ position: 'relative', zIndex: 1, py: { xs: 5, md: 6 } }}>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'minmax(230px,.8fr) minmax(0,1.35fr)' }, gap: { xs: 4.5, md: 8 } }}>
            <Box><BrandLogo footer/><Typography variant="body2" color="rgba(255,255,255,.4)" mt={1.5} lineHeight={1.55} sx={{ maxWidth: 270 }}>Видеоплеер для совместного просмотра.</Typography></Box>
            <Box component="nav" aria-label="Навигация в подвале" sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2,minmax(0,1fr))', sm: 'repeat(3,minmax(0,1fr))' }, gap: { xs: 3.5, sm: 5 } }}>
              <FooterLinkGroup title="Смотреть">
                <FooterLink href={siteUrl} onClick={openSite}>Открыть Watch</FooterLink>
                <FooterLink href="#apps">Приложения</FooterLink>
              </FooterLinkGroup>
              <FooterLinkGroup title="Связь">
                <FooterLink href="#feedback">Обратная связь</FooterLink>
              </FooterLinkGroup>
              <FooterLinkGroup title="Документы">
                <FooterLink href={withRuntimeBase('/terms')}>Условия</FooterLink>
                <FooterLink href={withRuntimeBase('/privacy')}>Конфиденциальность</FooterLink>
              </FooterLinkGroup>
            </Box>
          </Box>
          <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" spacing={1} sx={{ mt: { xs: 4.5, md: 5.5 }, pt: 2.5, borderTop: '1px solid rgba(255,255,255,.07)' }}>
            <Typography variant="caption" color="rgba(255,255,255,.28)">© {new Date().getFullYear()} Watch</Typography>
            <Typography variant="caption" color="rgba(255,255,255,.28)" sx={{ letterSpacing: '.05em' }}>Одно кино. Один момент. Где угодно.</Typography>
          </Stack>
        </Container>
      </Box>
    </Box>
  );
};
