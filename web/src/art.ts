// Generated art lives in public/art as resen-art-<subject>.webp; a missing subject falls back to an existing file, never a broken image.
const files = __ART__;
export function art(subject: string): { src: string } {
  const hit = files.find((f) => f === `resen-art-${subject}.webp`) ?? files.find((f) => f.startsWith('resen-art-'));
  return { src: `/art/${hit ?? 'resen-mark.webp'}` };
}
