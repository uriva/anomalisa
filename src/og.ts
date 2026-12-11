const staticImageUrl = (filename: string) =>
  import.meta.url
    ? new URL(`../web/${filename}`, import.meta.url)
    : `../web/${filename}`;

const imageCache = new Map<string, Uint8Array<ArrayBuffer>>();

const getStaticImage = async (
  filename: string,
): Promise<Uint8Array<ArrayBuffer>> => {
  const cached = imageCache.get(filename);
  if (cached) return cached;
  const image = await Deno.readFile(staticImageUrl(filename));
  imageCache.set(filename, image);
  return image;
};

const pngResponse = async (filename: string) =>
  new Response(await getStaticImage(filename), {
    headers: {
      "Cache-Control": "public, max-age=86400",
      "Content-Type": "image/png",
    },
  });

export const ogImageResponse = () => pngResponse("og.png");

export const iconImageResponse = () => pngResponse("icon.png");
