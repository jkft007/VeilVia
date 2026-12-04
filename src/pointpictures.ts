import type { Rgba } from './codeart';

export interface PointPhoto {
  file: string;
  label: string;
}

// Bundled CC0 photographs; source pages and photographers are credited in README.md.
export const PICTURE_THEMES: ReadonlyArray<{ key: string; label: string; photos: readonly PointPhoto[] }> = [
  { key: 'christmas', label: 'Christmas', photos: [
    { file: 'christmas-decorations.jpg', label: 'Christmas decorations' },
    { file: 'christmas-berlin.jpg', label: 'Christmas in Berlin' },
  ] },
  { key: 'woodland', label: 'Woodland', photos: [
    { file: 'woodland-highpark.jpg', label: 'Highpark Wood path' },
    { file: 'woodland-france.jpg', label: 'Forest path in Cleron' },
  ] },
  { key: 'coast', label: 'Coast & boats', photos: [
    { file: 'coast-maine.jpg', label: 'Boothbay Harbor, Maine' },
    { file: 'coast-picton.jpg', label: 'Boats in Picton, New Zealand' },
  ] },
  { key: 'mountains', label: 'Mountains & lakes', photos: [
    { file: 'mountains-lake.jpg', label: 'Mountain lake landscape' },
    { file: 'mountains-blue-lake.jpg', label: 'Blue Mountain Lake' },
  ] },
  { key: 'gardens', label: 'Gardens & flowers', photos: [
    { file: 'garden-hamilton-1.jpg', label: 'Hamilton Gardens flower beds' },
    { file: 'garden-hamilton-2.jpg', label: 'Hamilton Gardens paths' },
  ] },
  { key: 'winter', label: 'Winter landscapes', photos: [
    { file: 'winter-forest.jpg', label: 'Snowy forest near Villard-Reculas' },
    { file: 'winter-village.jpg', label: 'Snow-covered Hunan village' },
  ] },
];

export function choosePointPhoto(choice: string, previous?: string, random = Math.random): PointPhoto {
  const theme = PICTURE_THEMES.find((entry) => choice === `theme:${entry.key}`);
  if (!theme) throw new Error('Choose a picture theme.');
  const alternatives = theme.photos.filter((photo) => photo.file !== previous);
  const photos = alternatives.length ? alternatives : theme.photos;
  return photos[Math.floor(random() * photos.length)];
}

export async function loadPointPhoto(photo: PointPhoto): Promise<Rgba> {
  const image = new Image();
  image.decoding = 'async';
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('Could not load the themed photo. Try Generate again, choose another theme, or use your own picture.'));
    image.src = new URL(`point-pictures/${photo.file}`, document.baseURI).href;
  });
  if (!image.naturalWidth || !image.naturalHeight) throw new Error('The themed photo is empty.');
  const scale = Math.min(1, 1280 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return { width: canvas.width, height: canvas.height, data: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
}
