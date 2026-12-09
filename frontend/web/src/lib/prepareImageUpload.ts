/** Longest edge aligned with backend IMAGE_VARIANT_LARGE_EDGE. */
export const IMAGE_UPLOAD_MAX_EDGE = 1600
/** Skip re-encode when the file is already small enough for catalog use. */
export const IMAGE_UPLOAD_SKIP_BYTES = 800 * 1024
export const IMAGE_UPLOAD_QUALITY = 0.82

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

export function isImageUploadPurpose(purpose: string): boolean {
  return (
    purpose === 'product_image' ||
    purpose === 'image_search' ||
    purpose === 'profile_photo' ||
    purpose === 'organisation_logo'
  )
}

function replaceExtension(name: string, extension: string): string {
  const base = name.replace(/\.[^.]+$/, '') || 'foto'
  return `${base}.${extension}`
}

function scaleSize(width: number, height: number, maxEdge: number) {
  const longest = Math.max(width, height)
  if (longest <= maxEdge) return { width, height }
  const scale = maxEdge / longest
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

async function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: string,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), type, quality)
  })
}

/**
 * Resize/compress display images before prepare→PUT→complete.
 * Returns the original file when it already fits the size/edge budget, or when
 * the browser cannot decode/encode it (upload path still works as before).
 */
export async function prepareImageForUpload(file: File): Promise<File> {
  if (!IMAGE_TYPES.has(file.type)) return file

  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    return file
  }

  try {
    const { width, height } = scaleSize(
      bitmap.width,
      bitmap.height,
      IMAGE_UPLOAD_MAX_EDGE,
    )
    const alreadyFits =
      bitmap.width === width &&
      bitmap.height === height &&
      file.size <= IMAGE_UPLOAD_SKIP_BYTES
    if (alreadyFits) return file

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) return file
    context.drawImage(bitmap, 0, 0, width, height)

    const webp = await canvasToBlob(canvas, 'image/webp', IMAGE_UPLOAD_QUALITY)
    if (webp && webp.size > 0 && (file.type !== 'image/webp' || webp.size < file.size)) {
      return new File([webp], replaceExtension(file.name, 'webp'), { type: 'image/webp' })
    }

    const jpeg = await canvasToBlob(canvas, 'image/jpeg', IMAGE_UPLOAD_QUALITY)
    if (jpeg && jpeg.size > 0) {
      return new File([jpeg], replaceExtension(file.name, 'jpg'), { type: 'image/jpeg' })
    }
    return file
  } finally {
    bitmap.close()
  }
}
