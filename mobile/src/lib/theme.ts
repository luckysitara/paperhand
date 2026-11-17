export type Mode = 'paper' | 'live';

/**
 * Paper mode looks like graph paper. Live mode turns the whole app to ink, with amber
 * as the real-money signal, so nobody mistakes one for the other at a glance.
 */
export const palettes = {
  paper: {
    bg: '#E8EDF1',
    grid: '#D5DEE6',
    surface: '#F7F9FB',
    ink: '#15233F',
    muted: '#5A6A80',
    line: '#C3CEDA',
    accent: '#2B4C9B',
    onAccent: '#FFFFFF',
    up: '#17804A',
    down: '#C0352B',
    upSoft: '#DCEFE4',
    downSoft: '#F6DEDB',
  },
  live: {
    bg: '#0E1A33',
    grid: '#16264A',
    surface: '#14244A',
    ink: '#EEF2FA',
    muted: '#93A3C2',
    line: '#2A3D66',
    accent: '#F2C14E',
    onAccent: '#0E1A33',
    up: '#3CC47F',
    down: '#F06A5E',
    upSoft: '#173A36',
    downSoft: '#3A2338',
  },
} as const;

export type Palette = (typeof palettes)[Mode];

export const font = {
  regular: 'SpaceGrotesk_400Regular',
  medium: 'SpaceGrotesk_500Medium',
  bold: 'SpaceGrotesk_700Bold',
} as const;

/** Type scale (modular, ratio ~1.25). */
export const size = { xs: 12, sm: 14, md: 16, lg: 20, xl: 25, xxl: 40, dial: 52 } as const;
export const space = (n: number) => n * 4;
export const radius = { sm: 6, md: 12, lg: 20, pill: 999 } as const;
