import { ApiFailure } from "./api";

const MAX_SIDE = 800;
const MAX_BYTES = 400_000;

/** A photo small enough for the API. Drawing it again also removes what the phone adds, such as the place where it was taken. */
export async function smallPhoto(file: File): Promise<Blob> {
  const image = await createImageBitmap(file).catch(() => {
    throw new ApiFailure("invalid_photo");
  });
  const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  const context = canvas.getContext("2d")!;
  // JPEG has no transparency: without this it turns black.
  context.fillStyle = "white";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.85, 0.6, 0.4]) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (blob && blob.size <= MAX_BYTES) return blob;
  }
  throw new ApiFailure("invalid_photo");
}
