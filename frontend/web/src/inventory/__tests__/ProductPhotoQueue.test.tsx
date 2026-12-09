import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ProductPhotoQueue, type StagedPhoto } from '../ProductPhotoQueue'

const originalUserAgent = navigator.userAgent

function setUserAgent(value: string) {
  Object.defineProperty(window.navigator, 'userAgent', {
    configurable: true,
    value,
  })
}

afterEach(() => {
  setUserAgent(originalUserAgent)
})

function renderQueue(overrides: Partial<Parameters<typeof ProductPhotoQueue>[0]> = {}) {
  render(
    <ProductPhotoQueue
      photos={[]}
      primaryId={null}
      captureOnPhone
      required
      onAdd={() => undefined}
      onRemove={() => undefined}
      onPrimaryChange={() => undefined}
      {...overrides}
    />,
  )
}

describe('ProductPhotoQueue', () => {
  it('en el computador abre el selector de archivos', () => {
    setUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0')
    renderQueue()
    const input = screen.getByLabelText('Subir fotos')
    expect(input).not.toHaveAttribute('capture')
    expect(input).toHaveAttribute('multiple')
  })

  it('en un celular abre la cámara trasera', () => {
    setUserAgent(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
    )
    renderQueue()
    const input = screen.getByLabelText('Tomar foto')
    expect(input).toHaveAttribute('capture', 'environment')
    expect(input).not.toHaveAttribute('multiple')
  })

  it('permite elegir otra foto como principal', async () => {
    const onPrimaryChange = vi.fn()
    const photos: StagedPhoto[] = [
      {
        id: 'photo-1',
        file: new File(['a'], 'a.jpg', { type: 'image/jpeg' }),
        previewUrl: 'blob:a',
      },
      {
        id: 'photo-2',
        file: new File(['b'], 'b.jpg', { type: 'image/jpeg' }),
        previewUrl: 'blob:b',
      },
    ]
    renderQueue({
      photos,
      primaryId: 'photo-1',
      required: false,
      captureOnPhone: false,
      onPrimaryChange,
    })

    expect(screen.getByText('Principal')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Usar como principal' }))
    expect(onPrimaryChange).toHaveBeenCalledWith('photo-2')
  })
})
