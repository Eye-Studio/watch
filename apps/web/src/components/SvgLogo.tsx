import { Box } from '@mui/material';

interface SvgLogoProps {
  invert?: boolean;
  animate?: boolean;
  simple?: boolean;
  size?: number;
}

export const SvgLogo: React.FC<SvgLogoProps> = ({
  invert = false,
  animate = false,
  simple = false,
  size = 164,
}) => (
  <Box
    sx={{
      width: size,
      height: size,
      color: invert ? '#fff' : '#000',
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      filter: invert ? 'drop-shadow(0 12px 36px rgba(0,0,0,0.28))' : 'none',
      '& svg': {
        width: '100%',
        height: '100%',
        overflow: 'visible',
      },
      '& .triangle': animate
        ? {
            transformBox: 'fill-box',
            transformOrigin: 'center',
            animationDuration: '3s',
            animationTimingFunction: 'ease-in-out',
            animationIterationCount: 'infinite',
            willChange: simple ? 'transform, opacity' : 'transform, opacity, filter',
          }
        : undefined,
      '& .triangle-a': animate
        ? {
            animationName: 'watchLogoJitterA',
          }
        : undefined,
      '& .triangle-b': animate
        ? {
            animationName: 'watchLogoJitterB',
            animationDelay: '1s',
          }
        : undefined,
      '& .triangle-c': animate
        ? {
            animationName: 'watchLogoJitterC',
            animationDelay: '2s',
          }
        : undefined,
      '@keyframes watchLogoJitterA': simple ? {
        '0%': {
          opacity: 1,
        },
        '50%': {
          opacity: 0.25,
        },
        '100%': {
          opacity: 1,
        },
      } : {
        '0%, 100%': {
          transform: 'translate3d(0, 0, 0) scale(1)',
          opacity: 0.4,
          filter: 'blur(0px) drop-shadow(0 0 0 rgba(255,255,255,0))',
        },
        '18%': {
          transform: 'translate3d(-2px, -1px, 0) scale(0.95)',
          opacity: 0.7,
          filter: 'blur(0.15px) drop-shadow(0 0 7px rgba(255,255,255,0.25))',
        },
        '34%': {
          transform: 'translate3d(2px, 1px, 0) scale(1.05)',
          opacity: 1,
          filter: 'blur(0.35px) drop-shadow(0 0 18px rgba(255,255,255,0.5))',
        },
        '56%': {
          transform: 'translate3d(-1px, 2px, 0) scale(1)',
          opacity: 0.8,
          filter: 'blur(0.12px) drop-shadow(0 0 10px rgba(255,255,255,0.75))',
        },
        '78%': {
          transform: 'translate3d(1px, -2px, 0) scale(0.95)',
          opacity: 0.6,
          filter: 'blur(0.08px) drop-shadow(0 0 5px rgba(255,255,255,0.5))',
        },
      },
      '@keyframes watchLogoJitterB': simple ? {
        '0%': {
          opacity: 1,
        },
        '50%': {
          opacity: 0.25,
        },
        '100%': {
          opacity: 1,
        },
      } : {
        '0%, 100%': {
          transform: 'translate3d(0, 0, 0) scale(1)',
          opacity: 0.4,
          filter: 'blur(0px) drop-shadow(0 0 0 rgba(255,255,255,0))',
        },
        '22%': {
          transform: 'translate3d(2px, -2px, 0) scale(1.05)',
          opacity: 0.7,
          filter: 'blur(0.14px) drop-shadow(0 0 8px rgba(255,255,255,0.25))',
        },
        '38%': {
          transform: 'translate3d(-1px, 1px, 0) scale(0.95)',
          opacity: 1,
          filter: 'blur(0.38px) drop-shadow(0 0 20px rgba(255,255,255,0.5))',
        },
        '60%': {
          transform: 'translate3d(1px, 2px, 0) scale(1)',
          opacity: 0.8,
          filter: 'blur(0.1px) drop-shadow(0 0 11px rgba(255,255,255,0.75))',
        },
        '82%': {
          transform: 'translate3d(-2px, -1px, 0) scale(0.95)',
          opacity: 0.6,
          filter: 'blur(0.06px) drop-shadow(0 0 5px rgba(255,255,255,0.5))',
        },
      },
      '@keyframes watchLogoJitterC': simple ? {
        '0%': {
          opacity: 1,
        },
        '50%': {
          opacity: 0.25,
        },
        '100%': {
          opacity: 1,
        },
      } : {
        '0%, 100%': {
          transform: 'translate3d(0, 0, 0) scale(1)',
          opacity: 0.4,
          filter: 'blur(0px) drop-shadow(0 0 0 rgba(255,255,255,0))',
        },
        '20%': {
          transform: 'translate3d(-1px, 2px, 0) scale(1.05)',
          opacity: 0.7,
          filter: 'blur(0.16px) drop-shadow(0 0 8px rgba(255,255,255,0.25))',
        },
        '42%': {
          transform: 'translate3d(2px, -1px, 0) scale(0.95)',
          opacity: 1,
          filter: 'blur(0.32px) drop-shadow(0 0 19px rgba(255,255,255,0.5))',
        },
        '64%': {
          transform: 'translate3d(-2px, -1px, 0) scale(1)',
          opacity: 0.8,
          filter: 'blur(0.11px) drop-shadow(0 0 10px rgba(255,255,255,0.75))',
        },
        '84%': {
          transform: 'translate3d(1px, 1px, 0) scale(1.05)',
          opacity: 0.6,
          filter: 'blur(0.07px) drop-shadow(0 0 5px rgba(255,255,255,0.5))',
        },
      },
    }}
  >
    <svg style={{
      filter: 'drop-shadow(0 0 8px rgba(255, 255, 255, 0.75))',
    }} viewBox="0 0 1024 672" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path
        className="triangle triangle-a"
        fill="currentColor"
        d="M407.056 327.052c-2.203-2.04-2.353-4.339-2.352-6.72.01-44.136-.017-88.272.028-132.408.008-7.852 4.154-10.074 10.999-5.981 37.296 22.304 74.578 44.632 111.851 66.973 6.37 3.818 6.35 8.721-.034 12.46-36.201 21.203-72.403 42.404-108.639 63.546-3.506 2.045-6.987 4.961-11.853 2.13Z"
      />
      <path
        className="triangle triangle-b"
        fill="currentColor"
        d="M449.116 465.158c-11.136 6.42-21.89 12.777-32.796 18.862-7.452 4.157-11.538 1.719-11.546-6.696-.04-42.983-.042-85.966-.024-128.949.003-8.428 4.238-10.975 11.419-6.736 37.431 22.096 74.83 44.246 112.211 66.426 5.7 3.382 5.522 8.496-.476 11.977-11.09 6.436-22.308 12.65-33.436 19.022-15.03 8.606-30.025 17.274-45.352 26.094Z"
      />
      <path
        className="triangle triangle-c"
        fill="currentColor"
        d="M577.93 279.034c29.522 17.521 58.743 34.836 87.947 52.182 5.853 3.477 5.776 8.285-.22 11.737-36.647 21.1-73.311 42.171-109.987 63.221-1.574.903-3.254 1.771-4.997 2.202-4.502 1.114-7.52-1.148-7.933-5.741-.104-1.157-.047-2.33-.047-3.495-.006-42.137-.015-84.274-.009-126.411.001-10.145 3.829-12.333 12.622-7.177 7.468 4.379 14.88 8.854 22.624 13.482Z"
      />
    </svg>
  </Box>
);
