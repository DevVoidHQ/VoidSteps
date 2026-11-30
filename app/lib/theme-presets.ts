import type { ThemeTokens } from "./theme-types";

/**
 * Every theme is exactly 4 colors. See `theme-types.ts`.
 * Values are HSL strings without the `hsl()` wrapper.
 */

// DevVoid brand - default
const devVoidTheme: ThemeTokens = {
  background: "44 10% 97%",
  foreground: "43 8% 10%",
  primary: "222 90% 30%", // #083291
  accent: "348 42% 58%", // #c26579
};

// Light themes. Light counterparts of the dark presets plus a warm paper one;
// light or dark is inferred from the background, as everywhere else.
const paperTheme: ThemeTokens = {
  background: "40 33% 95%",
  foreground: "30 12% 12%",
  primary: "215 60% 38%",
  accent: "16 65% 46%",
};

const githubLightTheme: ThemeTokens = {
  background: "0 0% 100%",
  foreground: "210 12% 16%", // #24292f
  primary: "212 92% 45%", // #0969da
  accent: "137 66% 30%", // #1a7f37
};

const solarizedLightTheme: ThemeTokens = {
  background: "44 87% 94%", // #fdf6e3
  foreground: "192 81% 14%", // #073642
  primary: "205 69% 35%", // #268bd2, deepened for contrast
  accent: "331 64% 44%", // #d33682, deepened for contrast
};

const catppuccinLatteTheme: ThemeTokens = {
  background: "220 23% 95%", // #eff1f5
  foreground: "234 16% 30%", // #4c4f69, a touch deeper
  primary: "220 91% 50%", // #1e66f5
  accent: "266 85% 55%", // #8839ef
};

const rosePineDawnTheme: ThemeTokens = {
  background: "32 57% 95%", // #faf4ed
  foreground: "248 19% 32%", // #575279, a touch deeper
  primary: "197 53% 34%", // pine #286983
  accent: "343 35% 50%", // love #b4637a
};

const nordLightTheme: ThemeTokens = {
  background: "218 27% 94%", // snow storm #eceff4
  foreground: "220 16% 22%", // #2e3440
  primary: "213 32% 38%", // #5e81ac, deepened for contrast
  accent: "354 42% 43%", // #bf616a, deepened for contrast
};

const gruvboxLightTheme: ThemeTokens = {
  background: "48 87% 88%", // #fbf1c7
  foreground: "20 5% 22%", // #3c3836
  primary: "189 89% 25%", // #076678
  accent: "358 100% 31%", // #9d0006
};

const oneLightTheme: ThemeTokens = {
  background: "0 0% 98%", // #fafafa
  foreground: "230 8% 24%", // #383a42
  primary: "221 87% 50%", // #4078f2, deepened for contrast
  accent: "301 63% 40%", // #a626a4
};

// Minimal dark - pure black/white + brand
const darkTheme: ThemeTokens = {
  background: "0 0% 4%",
  foreground: "0 0% 96%",
  primary: "222 80% 65%",
  accent: "348 65% 70%",
};

const oceanTheme: ThemeTokens = {
  background: "200 30% 5%",
  foreground: "180 20% 95%",
  primary: "190 80% 55%",
  accent: "170 70% 50%",
};

const forestTheme: ThemeTokens = {
  background: "140 30% 5%",
  foreground: "120 20% 95%",
  primary: "150 60% 50%",
  accent: "80 50% 55%",
};

const sunsetTheme: ThemeTokens = {
  background: "20 30% 5%",
  foreground: "30 20% 95%",
  primary: "25 90% 60%",
  accent: "340 80% 60%",
};

const midnightPurpleTheme: ThemeTokens = {
  background: "250 40% 8%",
  foreground: "250 20% 95%",
  primary: "270 80% 70%",
  accent: "310 70% 65%",
};

const cyberpunkTheme: ThemeTokens = {
  background: "300 15% 8%",
  foreground: "180 100% 90%",
  primary: "320 100% 65%",
  accent: "180 100% 50%",
};

const nordTheme: ThemeTokens = {
  background: "220 16% 22%",
  foreground: "218 27% 94%",
  primary: "193 43% 67%",
  accent: "179 25% 65%",
};

const draculaTheme: ThemeTokens = {
  background: "231 15% 18%",
  foreground: "60 30% 96%",
  primary: "326 100% 74%",
  accent: "191 97% 77%",
};

const monokaiTheme: ThemeTokens = {
  background: "70 8% 15%",
  foreground: "60 36% 96%",
  primary: "186 100% 69%",
  accent: "340 100% 68%",
};

const gruvboxTheme: ThemeTokens = {
  background: "34 25% 20%",
  foreground: "43 19% 88%",
  primary: "39 67% 69%",
  accent: "24 58% 62%",
};

const tokyoNightTheme: ThemeTokens = {
  background: "235 18% 12%",
  foreground: "224 13% 87%",
  primary: "217 92% 76%",
  accent: "267 84% 81%",
};

const rosePineTheme: ThemeTokens = {
  background: "249 22% 12%",
  foreground: "245 50% 91%",
  primary: "2 55% 83%",
  accent: "35 88% 72%",
};

const solarizedDarkTheme: ThemeTokens = {
  background: "192 100% 3%",
  foreground: "44 87% 94%",
  primary: "175 59% 45%",
  accent: "205 69% 55%",
};

const catppuccinMochaTheme: ThemeTokens = {
  background: "240 21% 12%",
  foreground: "226 64% 88%",
  primary: "267 84% 81%",
  accent: "316 72% 86%",
};

const oneDarkTheme: ThemeTokens = {
  background: "220 13% 18%",
  foreground: "219 14% 76%",
  primary: "207 82% 66%",
  accent: "286 60% 67%",
};

const ayuDarkTheme: ThemeTokens = {
  background: "220 27% 10%",
  foreground: "40 14% 80%",
  primary: "35 100% 67%",
  accent: "200 50% 60%",
};

const kanagawaTheme: ThemeTokens = {
  background: "225 17% 14%",
  foreground: "39 14% 80%",
  primary: "252 56% 72%",
  accent: "35 76% 60%",
};

const evergreenTheme: ThemeTokens = {
  background: "150 12% 10%",
  foreground: "44 27% 85%",
  primary: "142 40% 58%",
  accent: "30 50% 60%",
};

const synthwaveTheme: ThemeTokens = {
  background: "270 40% 8%",
  foreground: "300 30% 92%",
  primary: "300 100% 72%",
  accent: "195 100% 60%",
};

export const themePresets = {
  devvoid: devVoidTheme,
  paper: paperTheme,
  githubLight: githubLightTheme,
  solarizedLight: solarizedLightTheme,
  catppuccinLatte: catppuccinLatteTheme,
  rosePineDawn: rosePineDawnTheme,
  nordLight: nordLightTheme,
  gruvboxLight: gruvboxLightTheme,
  oneLight: oneLightTheme,
  dark: darkTheme,
  ocean: oceanTheme,
  forest: forestTheme,
  sunset: sunsetTheme,
  midnightPurple: midnightPurpleTheme,
  cyberpunk: cyberpunkTheme,
  nord: nordTheme,
  dracula: draculaTheme,
  monokai: monokaiTheme,
  gruvbox: gruvboxTheme,
  tokyoNight: tokyoNightTheme,
  rosePine: rosePineTheme,
  solarizedDark: solarizedDarkTheme,
  catppuccinMocha: catppuccinMochaTheme,
  oneDark: oneDarkTheme,
  ayuDark: ayuDarkTheme,
  kanagawa: kanagawaTheme,
  evergreen: evergreenTheme,
  synthwave: synthwaveTheme,
} as const;

export type ThemePresetName = keyof typeof themePresets;
