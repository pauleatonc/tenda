import * as ImageManipulator from 'expo-image-manipulator'
import { Image } from 'react-native'

import type { PickedImage } from './mobile-upload'

/** Longest edge aligned with backend IMAGE_VARIANT_LARGE_EDGE. */
export const IMAGE_UPLOAD_MAX_EDGE = 1600
/** Skip re-encode when the file is already small enough for catalog use. */
export const IMAGE_UPLOAD_SKIP_BYTES = 800 * 1024
export const IMAGE_UPLOAD_QUALITY = 0.82

function replaceExtension(name: string, extension: string): string {
  const base = name.replace(/\.[^.]+$/, '') || 'foto'
  return `${base}.${extension}`
}

function imageSize(uri: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    Image.getSize(
      uri,
      (width, height) => resolve({ width, height }),
      (error) => reject(error instanceof Error ? error : new Error(String(error))),
    )
  })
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

/**
 * Resize/compress display images before prepare→PUT→complete.
 * Returns the original when it already fits, or when manipulation fails.
 */
export async function prepareImageForUpload(image: PickedImage): Promise<PickedImage> {
  let width: number
  let height: number
  try {
    ;({ width, height } = await imageSize(image.uri))
  } catch {
    return image
  }

  const target = scaleSize(width, height, IMAGE_UPLOAD_MAX_EDGE)
  const alreadyFits =
    width === target.width &&
    height === target.height &&
    image.size <= IMAGE_UPLOAD_SKIP_BYTES
  if (alreadyFits) return image

  const actions: ImageManipulator.Action[] =
    width === target.width && height === target.height
      ? []
      : [{ resize: { width: target.width, height: target.height } }]

  try {
    let contentType = 'image/webp'
    let fileName = replaceExtension(image.fileName, 'webp')
    let result: ImageManipulator.ImageResult
    try {
      result = await ImageManipulator.manipulateAsync(image.uri, actions, {
        compress: IMAGE_UPLOAD_QUALITY,
        format: ImageManipulator.SaveFormat.WEBP,
      })
    } catch {
      result = await ImageManipulator.manipulateAsync(image.uri, actions, {
        compress: IMAGE_UPLOAD_QUALITY,
        format: ImageManipulator.SaveFormat.JPEG,
      })
      contentType = 'image/jpeg'
      fileName = replaceExtension(image.fileName, 'jpg')
    }

    const blob = await (await fetch(result.uri)).blob()
    return {
      ...image,
      uri: result.uri,
      fileName,
      contentType,
      size: blob.size,
      assetId: undefined,
    }
  } catch {
    return image
  }
}
