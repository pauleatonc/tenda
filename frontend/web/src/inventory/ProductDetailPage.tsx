import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'

import { AuthenticatedImage } from '../components/AuthenticatedImage'
import { EmptyState, Modal, StatusChip } from '../components/ui'
import { TendaApiError } from '../lib/http'
import {
  archiveProduct,
  fetchInventorySchema,
  fetchProductDetail,
  fetchProductMovements,
  invalidateInventoryCatalog,
  inventoryKeys,
  restoreProduct,
  updateProduct,
  type CustomField,
  type ProductRow,
} from './api'
import { StockAdjustDialog } from './StockAdjustDialog'
import {
  catalogStatusLabels,
  formatAttribute,
  formatDate,
  formatPrice,
  formatQuantity,
  formatSignedQuantity,
  movementLabels,
} from './format'
import { ProductMediaGallery } from './ProductMediaGallery'
import { ProductThresholdSetting } from './StockThresholdSettings'

type DraftValues = Record<string, string>

type ProductDraft = {
  name: string
  brand: string
  description: string
  marketingDescription: string
  catalogStatus: string
  purchasePrice: string
  salePrice: string
  attributes: DraftValues
}

function isBlank(value: string | undefined): boolean {
  return value === undefined || value.trim() === ''
}

function parsePrice(value: string): { ok: boolean; value: string | null } {
  if (isBlank(value)) return { ok: true, value: null }
  const numeric = Number(value)
  if (!Number.isInteger(numeric) || numeric < 0) return { ok: false, value: null }
  return { ok: true, value: String(numeric) }
}

function attributeToDraft(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  return String(value)
}

function coerceAttribute(field: CustomField, raw: string): unknown {
  if (isBlank(raw)) return null
  if (field.fieldType === 'boolean') return raw === 'true'
  if (field.fieldType === 'decimal') return raw.trim()
  return raw.trim()
}

function attributesFromDraft(
  fields: CustomField[],
  attributes: DraftValues,
): Record<string, unknown> {
  const extraAttributes: Record<string, unknown> = {}
  for (const field of fields) {
    const value = coerceAttribute(field, attributes[field.key] ?? '')
    if (value !== null) extraAttributes[field.key] = value
  }
  return extraAttributes
}

function draftFromProduct(product: ProductRow): ProductDraft {
  return {
    name: product.name,
    brand: product.brand,
    description: product.description,
    marketingDescription: product.marketingDescription,
    catalogStatus: product.catalogStatus,
    purchasePrice: product.purchasePrice ?? '',
    salePrice: product.salePrice ?? '',
    attributes: Object.fromEntries(
      Object.entries(product.extraAttributes).map(([key, value]) => [
        key,
        attributeToDraft(value),
      ]),
    ),
  }
}

export function ProductDetailPage() {
  const { productId = '' } = useParams<{ productId: string }>()
  const queryClient = useQueryClient()
  const [adjusting, setAdjusting] = useState(false)
  const [confirmArchive, setConfirmArchive] = useState(false)
  const [actionError, setActionError] = useState<TendaApiError | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<ProductDraft | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  const detail = useQuery({
    queryKey: inventoryKeys.product(productId),
    queryFn: () => fetchProductDetail(productId),
    enabled: Boolean(productId),
  })

  const schema = useQuery({
    queryKey: inventoryKeys.schema(true),
    queryFn: () => fetchInventorySchema(true),
  })

  const movements = useQuery({
    queryKey: inventoryKeys.movements(productId),
    queryFn: () => fetchProductMovements({ productId }),
    enabled: Boolean(productId),
  })

  const product = detail.data?.product

  useEffect(() => {
    if (product && editing && !draft) {
      setDraft(draftFromProduct(product))
    }
  }, [product, editing, draft])

  function refreshInventory() {
    invalidateInventoryCatalog(queryClient, productId)
  }

  function beginEdit() {
    if (!product) return
    setActionError(null)
    setFieldErrors({})
    setDraft(draftFromProduct(product))
    setEditing(true)
  }

  function cancelEdit() {
    setEditing(false)
    setDraft(null)
    setFieldErrors({})
    setActionError(null)
  }

  function updateDraft<K extends keyof ProductDraft>(key: K, value: ProductDraft[K]) {
    setDraft((current) => (current ? { ...current, [key]: value } : current))
  }

  const archive = useMutation({
    mutationFn: () => archiveProduct(productId),
    onSuccess: () => {
      setConfirmArchive(false)
      setActionError(null)
      refreshInventory()
    },
    onError: (error: unknown) => {
      setActionError(error instanceof TendaApiError ? error : null)
    },
  })

  const restore = useMutation({
    mutationFn: () => restoreProduct(productId),
    onSuccess: () => {
      setActionError(null)
      refreshInventory()
    },
    onError: (error: unknown) => {
      setActionError(error instanceof TendaApiError ? error : null)
    },
  })

  const save = useMutation({
    mutationFn: async () => {
      if (!draft) throw new Error('Sin borrador')
      const fields = schema.data?.fields ?? []
      const purchase = parsePrice(draft.purchasePrice)
      const sale = parsePrice(draft.salePrice)
      const errors: Record<string, string> = {}
      if (isBlank(draft.name)) errors.name = 'El nombre es obligatorio.'
      if (!purchase.ok) errors.purchasePrice = 'Usa un precio entero en CLP.'
      if (!sale.ok) errors.salePrice = 'Usa un precio entero en CLP.'
      if (Object.keys(errors).length) {
        setFieldErrors(errors)
        throw new Error('validation')
      }
      setFieldErrors({})
      return updateProduct({
        productId,
        name: draft.name.trim(),
        brand: draft.brand.trim(),
        description: draft.description.trim(),
        marketingDescription: draft.marketingDescription.trim(),
        catalogStatus: draft.catalogStatus,
        purchasePrice: purchase.value,
        salePrice: sale.value,
        clearPurchasePrice: purchase.value === null,
        clearSalePrice: sale.value === null,
        extraAttributes: attributesFromDraft(fields, draft.attributes),
      })
    },
    onSuccess: () => {
      setEditing(false)
      setDraft(null)
      setActionError(null)
      refreshInventory()
    },
    onError: (error: unknown) => {
      if (error instanceof Error && error.message === 'validation') return
      setActionError(error instanceof TendaApiError ? error : null)
    },
  })

  if (detail.isPending) {
    return <p aria-live="polite">Cargando producto…</p>
  }

  if (detail.isError) {
    return (
      <EmptyState
        title="No pudimos cargar el producto"
        description={
          detail.error instanceof TendaApiError
            ? detail.error.message
            : 'Revisa tu conexión e inténtalo nuevamente.'
        }
        action={
          <button
            className="button button--secondary"
            type="button"
            onClick={() => void detail.refetch()}
          >
            Reintentar
          </button>
        }
      />
    )
  }

  if (!detail.data || !product) {
    return (
      <EmptyState
        title="Producto no encontrado"
        description="El producto no existe o pertenece a otra Tienda."
        action={
          <Link className="button button--secondary" to="/app/inventario">
            Volver al inventario
          </Link>
        }
      />
    )
  }

  const { breakdown, orders, shipments } = detail.data
  const activeLines = breakdown.lines.filter((line) => line.kind !== 'available')
  const fields = schema.data?.fields ?? []
  const activeDraft = draft ?? draftFromProduct(product)
  const archived = product.catalogStatus === 'archived'
  const primaryPhoto =
    [...product.media]
      .sort((left, right) => Number(right.isPrimary) - Number(left.isPrimary))
      .at(0) ?? null

  return (
    <div className="product-detail">
      <header className="page-heading page-heading--split">
        <div>
          <p className="eyebrow">
            <Link to="/app/inventario">Inventario</Link>
          </p>
          {editing ? (
            <div className="field product-detail__title-field">
              <label className="sr-only" htmlFor="product-detail-name">
                Nombre
              </label>
              <input
                id="product-detail-name"
                className="product-detail__name-input"
                value={activeDraft.name}
                maxLength={160}
                aria-invalid={Boolean(fieldErrors.name)}
                onChange={(event) => updateDraft('name', event.target.value)}
              />
              {fieldErrors.name ? (
                <small className="field__error">{fieldErrors.name}</small>
              ) : null}
            </div>
          ) : (
            <h1>{product.name}</h1>
          )}
          <div className="stock-chips">
            {product.stock.available > 0 ? (
              <StatusChip
                status="available"
                label={`Disponible ${product.stock.available}`}
              />
            ) : (
              <StatusChip status="error" label="Sin unidades disponibles" />
            )}
            {product.stock.reserved > 0 ? (
              <StatusChip
                status="reserved"
                label={`Reservado ${product.stock.reserved}`}
              />
            ) : null}
            {product.stock.activeFulfilment > 0 ? (
              <StatusChip
                status="pending"
                label={`En proceso ${product.stock.activeFulfilment}`}
              />
            ) : null}
            <StatusChip
              status={product.catalogStatus === 'active' ? 'active' : 'coming_soon'}
              label={catalogStatusLabels[product.catalogStatus] ?? product.catalogStatus}
            />
          </div>
        </div>
        <div className="page-heading__actions">
          {editing ? (
            <>
              <button
                className="button button--secondary"
                type="button"
                disabled={save.isPending}
                onClick={cancelEdit}
              >
                Cancelar
              </button>
              <button
                className="button button--primary"
                type="button"
                disabled={save.isPending || archived}
                onClick={() => save.mutate()}
              >
                {save.isPending ? 'Guardando…' : 'Guardar cambios'}
              </button>
            </>
          ) : (
            <>
              <Link className="button button--secondary" to="/app/inventario">
                Volver al inventario
              </Link>
              <button
                className="button button--secondary"
                type="button"
                disabled={archived}
                onClick={beginEdit}
              >
                Editar
              </button>
              <button
                className="button button--primary"
                type="button"
                disabled={archived}
                onClick={() => setAdjusting(true)}
              >
                Ajustar stock
              </button>
              {archived ? (
                <button
                  className="button button--secondary"
                  type="button"
                  disabled={restore.isPending}
                  onClick={() => restore.mutate()}
                >
                  {restore.isPending ? 'Reactivando…' : 'Reactivar'}
                </button>
              ) : (
                <button
                  className="button button--secondary"
                  type="button"
                  onClick={() => setConfirmArchive(true)}
                >
                  Archivar
                </button>
              )}
            </>
          )}
        </div>
      </header>

      {actionError ? (
        <div className="form-message form-message--error" role="alert">
          <strong>No pudimos completar la acción</strong>
          <span>{actionError.message}</span>
          {actionError.correlationId ? (
            <small>Referencia: {actionError.correlationId}</small>
          ) : null}
        </div>
      ) : null}

      <section className="product-detail__hero" aria-label="Ficha del producto">
        <article className="detail-card product-detail__portrait">
          {primaryPhoto ? (
            <AuthenticatedImage
              className="product-detail__portrait-image"
              src={primaryPhoto.mediumUrl || primaryPhoto.url}
              alt=""
            />
          ) : (
            <div className="product-detail__portrait-empty">Sin foto principal</div>
          )}
        </article>

        <article className="detail-card product-detail__copy">
          <h2>Ficha</h2>
          {editing ? (
            <div className="product-detail__edit-grid">
              <div className="field">
                <label htmlFor="product-detail-brand">Marca</label>
                <input
                  id="product-detail-brand"
                  value={activeDraft.brand}
                  maxLength={80}
                  onChange={(event) => updateDraft('brand', event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="product-detail-status">Estado de catálogo</label>
                <select
                  id="product-detail-status"
                  value={activeDraft.catalogStatus}
                  disabled={archived}
                  onChange={(event) => updateDraft('catalogStatus', event.target.value)}
                >
                  <option value="active">Activo</option>
                  <option value="inactive">Inactivo</option>
                  <option value="archived">Archivado</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="product-detail-description">Descripción</label>
                <textarea
                  id="product-detail-description"
                  value={activeDraft.description}
                  maxLength={500}
                  rows={4}
                  onChange={(event) => updateDraft('description', event.target.value)}
                />
                <small className="field__hint">Hasta 500 caracteres.</small>
              </div>
              <div className="field">
                <label htmlFor="product-detail-marketing">Descripción de marketing</label>
                <textarea
                  id="product-detail-marketing"
                  value={activeDraft.marketingDescription}
                  maxLength={2500}
                  rows={7}
                  onChange={(event) =>
                    updateDraft('marketingDescription', event.target.value)
                  }
                />
                <small className="field__hint">Hasta 2500 caracteres.</small>
              </div>
              <dl className="product-detail__meta">
                <div>
                  <dt>Creado</dt>
                  <dd>{formatDate(product.createdAt)}</dd>
                </div>
              </dl>
            </div>
          ) : (
            <dl className="product-detail__meta">
              <div>
                <dt>Marca</dt>
                <dd>{product.brand || '—'}</dd>
              </div>
              <div>
                <dt>Descripción</dt>
                <dd className="product-detail__prose">
                  {product.description || 'Sin descripción corta.'}
                </dd>
              </div>
              <div>
                <dt>Marketing</dt>
                <dd className="product-detail__prose product-detail__prose--marketing">
                  {product.marketingDescription || 'Sin copy de marketing.'}
                </dd>
              </div>
              <div>
                <dt>Creado</dt>
                <dd>{formatDate(product.createdAt)}</dd>
              </div>
            </dl>
          )}
        </article>
      </section>

      <section className="detail-grid" aria-label="Resumen">
        <article className="detail-card">
          <h2>Inventario y precios</h2>
          {editing ? (
            <div className="product-detail__edit-grid">
              <div className="field">
                <label htmlFor="product-detail-purchase">Precio de compra ref.</label>
                <input
                  id="product-detail-purchase"
                  inputMode="numeric"
                  value={activeDraft.purchasePrice}
                  aria-invalid={Boolean(fieldErrors.purchasePrice)}
                  onChange={(event) => updateDraft('purchasePrice', event.target.value)}
                />
                {fieldErrors.purchasePrice ? (
                  <small className="field__error">{fieldErrors.purchasePrice}</small>
                ) : null}
              </div>
              <div className="field">
                <label htmlFor="product-detail-sale">Precio de venta ref.</label>
                <input
                  id="product-detail-sale"
                  inputMode="numeric"
                  value={activeDraft.salePrice}
                  aria-invalid={Boolean(fieldErrors.salePrice)}
                  onChange={(event) => updateDraft('salePrice', event.target.value)}
                />
                {fieldErrors.salePrice ? (
                  <small className="field__error">{fieldErrors.salePrice}</small>
                ) : null}
              </div>
              <dl>
                <div>
                  <dt>Total en inventario</dt>
                  <dd>{formatQuantity(product.stock.onHand)}</dd>
                </div>
                <div>
                  <dt>Disponible</dt>
                  <dd>{formatQuantity(product.stock.available)}</dd>
                </div>
                <div>
                  <dt>Reservado</dt>
                  <dd>{formatQuantity(product.stock.reserved)}</dd>
                </div>
              </dl>
            </div>
          ) : (
            <dl>
              <div>
                <dt>Total en inventario</dt>
                <dd>{formatQuantity(product.stock.onHand)}</dd>
              </div>
              <div>
                <dt>Disponible</dt>
                <dd>{formatQuantity(product.stock.available)}</dd>
              </div>
              <div>
                <dt>Reservado</dt>
                <dd>{formatQuantity(product.stock.reserved)}</dd>
              </div>
              <div>
                <dt>Precio de compra ref.</dt>
                <dd>{formatPrice(product.purchasePrice)}</dd>
              </div>
              <div>
                <dt>Precio de venta ref.</dt>
                <dd>{formatPrice(product.salePrice)}</dd>
              </div>
            </dl>
          )}
          <ProductThresholdSetting
            productId={product.id}
            value={product.lowStockThreshold}
            effective={product.effectiveLowStockThreshold}
          />
        </article>

        <article className="detail-card">
          <h2>Datos adicionales</h2>
          {fields.length ? (
            editing ? (
              <div className="product-detail__edit-grid">
                {fields.map((field) => {
                  const value = activeDraft.attributes[field.key] ?? ''
                  return (
                    <div className="field" key={field.id}>
                      <label htmlFor={`product-detail-attr-${field.key}`}>
                        {field.label}
                        {field.isActive ? '' : ' (columna desactivada)'}
                      </label>
                      {field.fieldType === 'single_select' ? (
                        <select
                          id={`product-detail-attr-${field.key}`}
                          value={value}
                          onChange={(event) =>
                            updateDraft('attributes', {
                              ...activeDraft.attributes,
                              [field.key]: event.target.value,
                            })
                          }
                        >
                          <option value="">Sin definir</option>
                          {field.options.map((option) => (
                            <option key={option.key} value={option.key}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      ) : field.fieldType === 'boolean' ? (
                        <select
                          id={`product-detail-attr-${field.key}`}
                          value={value}
                          onChange={(event) =>
                            updateDraft('attributes', {
                              ...activeDraft.attributes,
                              [field.key]: event.target.value,
                            })
                          }
                        >
                          <option value="">Sin definir</option>
                          <option value="true">Sí</option>
                          <option value="false">No</option>
                        </select>
                      ) : field.fieldType === 'short_text' ? (
                        <textarea
                          id={`product-detail-attr-${field.key}`}
                          rows={3}
                          value={value}
                          onChange={(event) =>
                            updateDraft('attributes', {
                              ...activeDraft.attributes,
                              [field.key]: event.target.value,
                            })
                          }
                        />
                      ) : (
                        <input
                          id={`product-detail-attr-${field.key}`}
                          type={field.fieldType === 'date' ? 'date' : 'text'}
                          inputMode={
                            field.fieldType === 'decimal' ? 'decimal' : undefined
                          }
                          value={value}
                          onChange={(event) =>
                            updateDraft('attributes', {
                              ...activeDraft.attributes,
                              [field.key]: event.target.value,
                            })
                          }
                        />
                      )}
                    </div>
                  )
                })}
              </div>
            ) : (
              <dl>
                {fields.map((field) => (
                  <div key={field.id}>
                    <dt>
                      {field.label}
                      {field.isActive ? '' : ' (columna desactivada)'}
                    </dt>
                    <dd>{formatAttribute(product.extraAttributes[field.key])}</dd>
                  </div>
                ))}
              </dl>
            )
          ) : (
            <p className="detail-card__empty">
              Este inventario no tiene columnas propias definidas.
            </p>
          )}
        </article>
      </section>

      <ProductMediaGallery
        productId={product.id}
        media={product.media}
        archived={archived}
      />

      <section
        className="detail-section"
        aria-label="Disponibilidad y operaciones activas"
      >
        <h2>Disponibilidad y operaciones activas</h2>
        <p className="detail-section__lead">
          <strong>{formatQuantity(breakdown.available)}</strong> unidades disponibles sin
          compromiso.
        </p>
        {activeLines.length ? (
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Operación</th>
                <th scope="col">Cantidad</th>
                <th scope="col">Precio efectivo</th>
                <th scope="col">Comprador</th>
                <th scope="col">Estado</th>
              </tr>
            </thead>
            <tbody>
              {activeLines.map((line, index) => (
                <tr key={`${line.kind}-${line.referenceId ?? index}`}>
                  <td>{line.label}</td>
                  <td>{formatQuantity(line.quantity)}</td>
                  <td>{formatPrice(line.effectivePrice)}</td>
                  <td>{line.buyerName || '—'}</td>
                  <td>{line.status || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="detail-card__empty">
            No hay reservas ni ventas activas para este producto.
          </p>
        )}
      </section>

      <section className="detail-section" aria-label="Movimientos">
        <h2>Movimientos</h2>
        {movements.isPending ? <p aria-live="polite">Cargando movimientos…</p> : null}
        {movements.data?.nodes.length ? (
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Fecha</th>
                <th scope="col">Tipo</th>
                <th scope="col">Cantidad</th>
                <th scope="col">Saldo posterior</th>
                <th scope="col">Motivo</th>
                <th scope="col">Responsable</th>
              </tr>
            </thead>
            <tbody>
              {movements.data.nodes.map((movement) => (
                <tr key={movement.id}>
                  <td>{formatDate(movement.createdAt)}</td>
                  <td>
                    {movementLabels[movement.movementType] ?? movement.movementType}
                  </td>
                  <td>{formatSignedQuantity(movement.quantity)}</td>
                  <td>{formatQuantity(movement.balanceAfter)}</td>
                  <td>{movement.reason || '—'}</td>
                  <td>{movement.actorName || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {movements.data && !movements.data.nodes.length ? (
          <p className="detail-card__empty">Este producto aún no registra movimientos.</p>
        ) : null}
        {movements.data?.pageInfo.hasNextPage ? (
          <p className="detail-card__empty">Se muestran los movimientos más recientes.</p>
        ) : null}
      </section>

      {(orders.totalCount > 0 || shipments.totalCount > 0) && (
        <section className="detail-grid" aria-label="Relacionados">
          {orders.totalCount > 0 ? (
            <article className="detail-card">
              <h2>Ventas relacionadas</h2>
              <p>{formatQuantity(orders.totalCount)} ventas registradas.</p>
            </article>
          ) : null}
          {shipments.totalCount > 0 ? (
            <article className="detail-card">
              <h2>Despachos relacionados</h2>
              <p>{formatQuantity(shipments.totalCount)} despachos registrados.</p>
            </article>
          ) : null}
        </section>
      )}

      {adjusting ? (
        <StockAdjustDialog product={product} onClose={() => setAdjusting(false)} />
      ) : null}

      {confirmArchive ? (
        <Modal
          title="Archivar producto"
          description="El producto deja de aparecer en el catálogo activo. El historial de movimientos se conserva."
          onClose={() => setConfirmArchive(false)}
          footer={
            <>
              <button
                className="button button--secondary"
                type="button"
                onClick={() => setConfirmArchive(false)}
              >
                Cancelar
              </button>
              <button
                className="button button--primary"
                type="button"
                disabled={archive.isPending}
                onClick={() => archive.mutate()}
              >
                {archive.isPending ? 'Archivando…' : 'Archivar producto'}
              </button>
            </>
          }
        >
          <p>
            ¿Quieres archivar <strong>{product.name}</strong>? Podrás reactivarlo más
            adelante y no se elimina ningún movimiento.
          </p>
          {product.stock.reserved > 0 ? (
            <p className="field__error">
              Este producto tiene {formatQuantity(product.stock.reserved)} unidades
              reservadas; libéralas antes de archivar.
            </p>
          ) : null}
        </Modal>
      ) : null}
    </div>
  )
}
