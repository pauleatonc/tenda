import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  IMAGE_UPLOAD_SKIP_BYTES,
  isImageUploadPurpose,
  prepareImageForUpload,
} from '../prepareImageUpload'

function fakeBitmap(width: number, height: number) {
  return {
    width,
    height,
    close: vi.fn(),
  } as unknown as ImageBitmap
}

describe('isImageUploadPurpose', () => {
  it('accepts display image purposes only', () => {
    expect(isImageUploadPurpose('product_image')).toBe(true)
    expect(isImageUploadPurpose('image_search')).toBe(true)
    expect(isImageUploadPurpose('profile_photo')).toBe(true)
    expect(isImageUploadPurpose('organisation_logo')).toBe(true)
    expect(isImageUploadPurpose('import_file')).toBe(false)
  })
})

describe('prepareImageForUpload', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('returns non-image files unchanged', async () => {
    const file = new File(['a,b'], 'datos.csv', { type: 'text/csv' })
    await expect(prepareImageForUpload(file)).resolves.toBe(file)
  })

  it('skips re-encode when dimensions and size already fit', async () => {
    const file = new File([new Uint8Array(100)], 'foto.jpg', { type: 'image/jpeg' })
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => fakeBitmap(800, 600)),
    )
    await expect(prepareImageForUpload(file)).resolves.toBe(file)
  })

  it('re-encodes oversized images to webp when possible', async () => {
    const large = new Uint8Array(IMAGE_UPLOAD_SKIP_BYTES + 10)
    const file = new File([large], 'producto.png', { type: 'image/png' })
    const bitmap = fakeBitmap(2000, 1000)
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => bitmap),
    )

    const drawImage = vi.fn()
    const webpBlob = new Blob([new Uint8Array(40)], { type: 'image/webp' })
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage }),
      toBlob: (callback: BlobCallback, type?: string) => {
        callback(type === 'image/webp' ? webpBlob : null)
      },
    }
    vi.spyOn(document, 'createElement').mockImplementation((tag) => {
      if (tag === 'canvas') return canvas as unknown as HTMLCanvasElement
      return document.createElement(tag)
    })

    const result = await prepareImageForUpload(file)
    expect(result).not.toBe(file)
    expect(result.type).toBe('image/webp')
    expect(result.name).toBe('producto.webp')
    expect(canvas.width).toBe(1600)
    expect(canvas.height).toBe(800)
    expect(bitmap.close).toHaveBeenCalled()
  })

  it('falls back to jpeg when webp encoding is unavailable', async () => {
    const file = new File([new Uint8Array(IMAGE_UPLOAD_SKIP_BYTES + 1)], 'foto.png', {
      type: 'image/png',
    })
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => fakeBitmap(1800, 900)),
    )
    const jpegBlob = new Blob([new Uint8Array(50)], { type: 'image/jpeg' })
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage: vi.fn() }),
      toBlob: (callback: BlobCallback, type?: string) => {
        callback(type === 'image/jpeg' ? jpegBlob : null)
      },
    }
    vi.spyOn(document, 'createElement').mockImplementation((tag) => {
      if (tag === 'canvas') return canvas as unknown as HTMLCanvasElement
      return document.createElement(tag)
    })

    const result = await prepareImageForUpload(file)
    expect(result.type).toBe('image/jpeg')
    expect(result.name).toBe('foto.jpg')
  })
})
