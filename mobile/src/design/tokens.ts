import { Platform } from 'react-native';

export const Palette = {
  // Primary canvases: Midnight Black & Deep Navy
  midnight: '#05070D',
  obsidian: '#080C16',
  navySurface: '#0D1426',
  navyElevated: '#131D36',
  navyHighlight: '#182442',
  navyBorder: '#1E2C4D',
  navyBorderSubtle: 'rgba(130, 154, 214, 0.14)',

  // Signature accents: Lunar Violet & Electric Blue
  lunarViolet: '#7C5CFF',
  lunarVioletBright: '#9B82FF',
  lunarVioletSoft: 'rgba(124, 92, 255, 0.16)',
  lunarVioletGlow: 'rgba(124, 92, 255, 0.34)',

  electricBlue: '#38BDF8',
  electricBlueBright: '#67D3FF',
  electricBlueSoft: 'rgba(56, 189, 248, 0.14)',
  electricBlueGlow: 'rgba(56, 189, 248, 0.28)',

  // Semantic states
  success: '#22C55E',
  successSoft: 'rgba(34, 197, 94, 0.15)',
  warning: '#F59E0B',
  warningSoft: 'rgba(245, 158, 11, 0.16)',
  danger: '#F43F5E',
  dangerSoft: 'rgba(244, 63, 94, 0.16)',

  // Accessible typography on dark surfaces (WCAG AA+)
  textPrimary: '#F3F6FC',
  textSecondary: '#A4B2CE',
  textMuted: '#7383A6',
  textInverse: '#05070D',
} as const;

export const Spacing = {
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 20,
  xl: 24,
  xxl: 32,
  xxxl: 40,
} as const;

export const Radii = {
  sm: 10,
  md: 16,
  lg: 22,
  xl: 28,
  pill: 999,
} as const;

export const FontFamily = Platform.select({
  android: {
    sans: 'sans-serif',
    medium: 'sans-serif-medium',
    mono: 'monospace',
  },
  ios: {
    sans: 'System',
    medium: 'System',
    mono: 'Menlo',
  },
  default: {
    sans: 'System',
    medium: 'System',
    mono: 'monospace',
  },
});

export const Typography = {
  display: {
    fontSize: 30,
    lineHeight: 36,
    fontWeight: '700' as const,
    letterSpacing: -0.6,
    color: Palette.textPrimary,
  },
  h1: {
    fontSize: 24,
    lineHeight: 30,
    fontWeight: '700' as const,
    letterSpacing: -0.4,
    color: Palette.textPrimary,
  },
  h2: {
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '600' as const,
    letterSpacing: -0.2,
    color: Palette.textPrimary,
  },
  h3: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '600' as const,
    letterSpacing: 0,
    color: Palette.textPrimary,
  },
  body: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: '400' as const,
    color: Palette.textPrimary,
  },
  bodySmall: {
    fontSize: 13,
    lineHeight: 19,
    fontWeight: '400' as const,
    color: Palette.textSecondary,
  },
  caption: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600' as const,
    letterSpacing: 0.7,
    textTransform: 'uppercase' as const,
    color: Palette.textMuted,
  },
  mono: {
    fontFamily: FontFamily.mono,
    fontSize: 12,
    lineHeight: 17,
    color: Palette.electricBlue,
  },
} as const;

export const GlowShadows = {
  violet: Platform.select({
    android: { elevation: 8 },
    default: {
      shadowColor: Palette.lunarViolet,
      shadowOffset: { width: 0, height: 6 },
      shadowOpacity: 0.35,
      shadowRadius: 16,
    },
  }),
  blue: Platform.select({
    android: { elevation: 6 },
    default: {
      shadowColor: Palette.electricBlue,
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.28,
      shadowRadius: 14,
    },
  }),
  subtle: Platform.select({
    android: { elevation: 3 },
    default: {
      shadowColor: '#000000',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.3,
      shadowRadius: 10,
    },
  }),
} as const;
