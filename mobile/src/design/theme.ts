import { Palette, Radii, Spacing, Typography } from './tokens';

export const LunaTheme = {
  palette: Palette,
  spacing: Spacing,
  radii: Radii,
  typography: Typography,
} as const;

export type LunaThemeType = typeof LunaTheme;
