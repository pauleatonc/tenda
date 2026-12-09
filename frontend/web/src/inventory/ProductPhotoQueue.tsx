import { useId } from 'react'

const MAX_CREATE_PHOTOS = 10

export type StagedPhoto = {
  id: string
  file: File
  previewUrl: string
  assetId?: string
}

export function createStagedPhoto(file: File): StagedPhoto {
  return {
    id: `${file.name}-${file.size}-${file.lastModified}-${crypto.randomUUID()}`,
    file,
    previewUrl: URL.createObjectURL ? URL.createObjectURL(file) : '',
  }
}

export function revokeStagedPhotos(photos: StagedPhoto[]) {
  for (const photo of photos) URL.revokeObjectURL(photo.previewUrl)
}

/** Phones only. Tablets and desktop browsers keep the file picker. */
export function isPhoneBrowser() {
  if (typeof navigator === 'undefined') return false
  return /iPhone|iPod|Android.+Mobile|Windows Phone/i.test(navigator.userAgent)
}

export function ProductPhotoQueue({
  photos,
  onAdd,
  onRemove,
  required = false,
  captureOnPhone = false,
}: {
  photos: StagedPhoto[]
  onAdd: (files: File[]) => void
  onRemove: (id: string) => void
  required?: boolean
  /** On a phone, open the rear camera instead of the gallery. */
  captureOnPhone?: boolean
}) {
  const inputId = useId()
  const remaining = MAX_CREATE_PHOTOS - photos.length
  const openCamera = captureOnPhone && isPhoneBrowser()
  const addLabel = photos.length
    ? 'Agregar fotos'
    : openCamera
      ? 'Tomar foto'
      : 'Subir fotos'

  return (
    <div className="photo-queue">
      <p className="fieldset-hint">
        {required && !photos.length
          ? openCamera
            ? 'Toma una foto del producto con la cámara para continuar.'
            : 'Sube al menos una foto para continuar. Puedes agregar hasta 10.'
          : `Hasta ${MAX_CREATE_PHOTOS} fotos. La primera será la principal.`}
      </p>
      <div className="photo-queue__control">
        <label className="button button--secondary button--compact" htmlFor={inputId}>
          {addLabel}
        </label>
        <input
          id={inputId}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple={openCamera ? undefined : true}
          capture={openCamera ? 'environment' : undefined}
          disabled={remaining <= 0}
          onClick={(event) => event.currentTarget.focus({ preventScroll: true })}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []).slice(0, remaining)
            if (files.length) onAdd(files)
            event.target.value = ''
          }}
        />
      </div>
      {photos.length ? (
        <ul className="photo-queue__list">
          {photos.map((photo, index) => (
            <li key={photo.id}>
              <img src={photo.previewUrl} alt="" />
              <span>{index === 0 ? 'Principal' : `Foto ${index + 1}`}</span>
              <button type="button" onClick={() => onRemove(photo.id)}>
                Quitar
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
