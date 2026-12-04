// The reveal animation names and the ids stored for them. Kept apart from the animations themselves (reveal-anim.ts,
// about 40 kB gzipped) so that creating an image never has to load them.
export type RevealStyle = 'matrix' | 'scramble' | 'typewriter' | 'pixelate' | 'iris' | 'fireworks' | 'curtain' | 'can' | 'flag' | 'moon' | 'plane' | 'swarm' | 'bubbles' | 'ufo' | 'spotlight' | 'jackpot' | 'ink' | 'safe' | 'train' | 'oldtype' | 'printer' | 'ticker' | 'radar' | 'film' | 'parade' | 'asteroids' | 'hearts' | 'flowers' | 'bomb' | 'wizard' | 'minions' | 'snowglobe' | 'rocket' | 'lightning' | 'helicopters' | 'banner' | 'balloons' | 'quill' | 'dominoes' | 'treasure' | 'paperplanes' | 'ghosts' | 'seance' | 'poltergeist' | 'haunted' | 'dragon' | 'panther' | 'roadrunner' | 'genie' | 'fartgun' | 'arrows' | 'tiles' | 'witches' | 'redarrows' | 'pirate' | 'fogwriter' | 'whale' | 'submarine' | 'bomber' | 'kraken' | 'thor' | 'spiders' | 'hatdance' | 'lasers' | 'earthquake' | 'volcano' | 'emoji' | 'sharks' | 'broomball' | 'zombies' | 'dissolve' | 'sandfall' | 'blackhole' | 'hammersmash' | 'shatter' | 'burnaway' | 'shredder' | 'melt' | 'rainwash' | 'acidrain' | 'icemelt' | 'shaken' | 'footsmash' | 'builder' | 'oddbods' | 'snowfall' | 'giftwrap' | 'christmastree' | 'sleigh';
export const STYLES: RevealStyle[] = [
  'matrix', 'scramble', 'typewriter', 'pixelate', 'iris', 'fireworks', 'curtain', 'can', 'flag', 'moon', 'plane',
  'swarm', 'bubbles', 'ufo', 'spotlight', 'jackpot', 'ink', 'safe', 'train', 'oldtype', 'printer',
  'ticker', 'radar', 'film', 'parade', 'asteroids',
  'hearts', 'flowers', 'bomb', 'wizard',
  'minions', 'snowglobe', 'rocket', 'lightning', 'helicopters', 'banner', 'balloons',
  'quill', 'dominoes', 'treasure', 'paperplanes', 'ghosts',
  'seance', 'poltergeist', 'haunted', 'dragon', 'panther', 'roadrunner', 'genie', 'fartgun', 'arrows', 'tiles', 'witches', 'redarrows', 'pirate', 'fogwriter', 'whale', 'submarine', 'bomber', 'kraken', 'thor', 'spiders', 'hatdance', 'lasers', 'earthquake', 'volcano', 'emoji', 'sharks', 'broomball', 'zombies',
  'dissolve', 'sandfall', 'blackhole', 'hammersmash', 'shatter', 'burnaway', 'shredder', 'melt', 'rainwash', 'acidrain', 'icemelt', 'shaken', 'footsmash', 'builder', 'oddbods',
  'snowfall', 'giftwrap', 'christmastree', 'sleigh',
];

// Stored in the sender's choice of animation instead of a style: show the message at once, with no animation.
export const NO_ANIM = 255;

// The position in STYLES (plus one) is stored inside encrypted images, so only ever append new styles.
export const styleToId = (s: RevealStyle): number => STYLES.indexOf(s) + 1;
export const idToStyle = (id: number | undefined): RevealStyle | undefined => (id ? STYLES[id - 1] : undefined);

// Theme ids share the encrypted animation byte, but are reserved separately from append-only style ids.
export const THEMES: ReadonlyArray<{ key: string; label: string; id: number; styles: readonly RevealStyle[] }> = [
  { key: 'christmas', label: 'Christmas & winter', id: 224, styles: ['snowglobe', 'icemelt', 'snowfall', 'giftwrap', 'christmastree', 'sleigh'] },
  { key: 'classic', label: 'Classic & digital', id: 225, styles: ['matrix', 'scramble', 'typewriter', 'pixelate', 'iris', 'curtain', 'spotlight', 'oldtype', 'printer', 'ticker', 'radar', 'film', 'quill', 'tiles'] },
  { key: 'celebration', label: 'Celebrations & romance', id: 226, styles: ['fireworks', 'jackpot', 'parade', 'hearts', 'flowers', 'balloons', 'hatdance', 'emoji'] },
  { key: 'magic', label: 'Magic & fantasy', id: 227, styles: ['ink', 'safe', 'wizard', 'dragon', 'genie', 'thor'] },
  { key: 'spooky', label: 'Spooky', id: 228, styles: ['ghosts', 'seance', 'poltergeist', 'haunted', 'witches', 'spiders', 'zombies', 'broomball'] },
  { key: 'travel', label: 'Space & travel', id: 229, styles: ['flag', 'moon', 'plane', 'ufo', 'train', 'asteroids', 'rocket', 'helicopters', 'banner', 'paperplanes', 'redarrows', 'submarine'] },
  { key: 'nature', label: 'Nature & animals', id: 230, styles: ['swarm', 'bubbles', 'lightning', 'fogwriter', 'whale', 'kraken', 'earthquake', 'volcano', 'sharks'] },
  { key: 'playful', label: 'Comedy & adventure', id: 231, styles: ['can', 'minions', 'dominoes', 'treasure', 'panther', 'roadrunner', 'fartgun', 'pirate', 'builder', 'oddbods'] },
  { key: 'action', label: 'Action & transformations', id: 232, styles: ['bomb', 'arrows', 'bomber', 'lasers', 'dissolve', 'sandfall', 'blackhole', 'hammersmash', 'shatter', 'burnaway', 'shredder', 'melt', 'rainwash', 'acidrain', 'shaken', 'footsmash'] },
];

export function revealChoiceToId(choice: string): number {
  const theme = THEMES.find((entry) => choice === `theme:${entry.key}`);
  const style = STYLES.find((entry) => entry === choice);
  return theme?.id ?? (style ? styleToId(style) : 0);
}

export function chooseRevealStyle(choice: string, senderId?: number, random = Math.random): RevealStyle | undefined {
  const style = STYLES.find((entry) => entry === choice);
  const theme = THEMES.find((entry) => choice === `theme:${entry.key}`) ??
    (!style ? THEMES.find((entry) => entry.id === senderId) : undefined);
  return theme ? theme.styles[Math.floor(random() * theme.styles.length)] : style ?? idToStyle(senderId);
}
