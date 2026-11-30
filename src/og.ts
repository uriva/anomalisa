const ogImageUrl = () =>
  import.meta.url ? new URL("../web/og.png", import.meta.url) : "../web/og.png";

const readOgImage = () => Deno.readFile(ogImageUrl());

const ogImageCacheKey = "og";
const ogImageCache = new Map<string, Uint8Array<ArrayBuffer>>();

const getOgImage = async (): Promise<Uint8Array<ArrayBuffer>> => {
  const cached = ogImageCache.get(ogImageCacheKey);
  if (cached) return cached;
  const image = await readOgImage();
  ogImageCache.set(ogImageCacheKey, image);
  return image;
};

export const ogImageResponse = async () =>
  new Response(await getOgImage(), {
    headers: {
      "Cache-Control": "public, max-age=86400",
      "Content-Type": "image/png",
    },
  });
