import { IMAGE_UPLOAD_SKIP_BYTES, prepareImageForUpload } from '../prepareImageUpload'
import type { PickedImage } from '../mobile-upload'

jest.mock('expo-image-manipulator', () => ({
  SaveFormat: { WEBP: 'webp', JPEG: 'jpeg' },
  manipulateAsync: jest.fn(),
}))

jest.mock('react-native', () => ({
  Image: {
    getSize: jest.fn(),
  },
}))

const ImageManipulator = jest.requireMock('expo-image-manipulator') as {
  SaveFormat: { WEBP: string; JPEG: string }
  manipulateAsync: jest.Mock
}
const { Image } = jest.requireMock('react-native') as {
  Image: { getSize: jest.Mock }
}

function baseImage(overrides: Partial<PickedImage> = {}): PickedImage {
  return {
    uri: 'file:///tmp/foto.jpg',
    fileName: 'foto.jpg',
    contentType: 'image/jpeg',
    size: 100,
    ...overrides,
  }
}

describe('prepareImageForUpload', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    globalThis.fetch = jest.fn() as typeof fetch
  })

  it('skips re-encode when dimensions and size already fit', async () => {
    Image.getSize.mockImplementation(
      (_uri: string, success: (w: number, h: number) => void) => success(800, 600),
    )
    const image = baseImage({ size: 100 })
    await expect(prepareImageForUpload(image)).resolves.toBe(image)
    expect(ImageManipulator.manipulateAsync).not.toHaveBeenCalled()
  })

  it('re-encodes oversized images to webp', async () => {
    Image.getSize.mockImplementation(
      (_uri: string, success: (w: number, h: number) => void) => success(2000, 1000),
    )
    ImageManipulator.manipulateAsync.mockResolvedValue({
      uri: 'file:///tmp/foto.webp',
      width: 1600,
      height: 800,
    })
    ;(globalThis.fetch as jest.Mock).mockResolvedValue({
      blob: async () => ({ size: 42 }),
    })

    const image = baseImage({
      size: IMAGE_UPLOAD_SKIP_BYTES + 10,
      fileName: 'producto.png',
    })
    const result = await prepareImageForUpload(image)

    expect(ImageManipulator.manipulateAsync).toHaveBeenCalledWith(
      image.uri,
      [{ resize: { width: 1600, height: 800 } }],
      expect.objectContaining({ format: 'webp', compress: 0.82 }),
    )
    expect(result.uri).toBe('file:///tmp/foto.webp')
    expect(result.contentType).toBe('image/webp')
    expect(result.fileName).toBe('producto.webp')
    expect(result.size).toBe(42)
    expect(result.assetId).toBeUndefined()
  })

  it('returns the original image when manipulation fails', async () => {
    Image.getSize.mockImplementation(
      (_uri: string, success: (w: number, h: number) => void) => success(1800, 900),
    )
    ImageManipulator.manipulateAsync.mockRejectedValue(new Error('unsupported'))
    const image = baseImage({ size: IMAGE_UPLOAD_SKIP_BYTES + 1 })
    await expect(prepareImageForUpload(image)).resolves.toBe(image)
  })
})
