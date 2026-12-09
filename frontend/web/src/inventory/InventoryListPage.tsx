import { keepPreviousData, useQuery } from '@tanstack/react-query'
import {
  columnVisibilityFeature,
  tableFeatures,
  useTable,
  type ColumnDef,
  type ColumnVisibilityState,
} from '@tanstack/react-table'
import { organisationHasBankDetails } from '@tenda/api-client'
import { Fragment, useEffect, useMemo, useState } from 'react'
import { Link, useOutletContext, useSearchParams } from 'react-router-dom'

import type { ViewerPayload } from '../auth/api'
import { AuthenticatedImage } from '../components/AuthenticatedImage'
import { EmptyState, SearchField, StatusChip } from '../components/ui'
import { TendaApiError } from '../lib/http'
import {
  fetchInventorySchema,
  fetchProducts,
  inventoryKeys,
  type CustomField,
  type ProductRow,
} from './api'
import { canGenerateSale } from './can-generate-sale'
import { ClampedText } from './ClampedText'
import { CustomFieldDialog } from './CustomFieldDialog'
import { GenerateSaleDialog } from './GenerateSaleDialog'
import { ProductRowExpansion } from './ProductRowExpansion'
import { StockAdjustDialog } from './StockAdjustDialog'
import { InventoryThresholdSetting } from './StockThresholdSettings'
import {
  catalogStatusLabels,
  formatAttribute,
  formatDate,
  formatPrice,
  formatQuantity,
} from './format'

function isLongTextField(field: CustomField): boolean {
  return field.fieldType === 'short_text'
}

type InventoryColumnMeta = {
  cellClassName?: string
}

function columnClassName(meta: unknown): string | undefined {
  if (!meta || typeof meta !== 'object' || !('cellClassName' in meta)) return undefined
  const value = (meta as InventoryColumnMeta).cellClassName
  return typeof value === 'string' ? value : undefined
}

const features = tableFeatures({ columnVisibilityFeature })
const PAGE_SIZE = 25
const VISIBILITY_STORAGE_KEY = 'tenda.inventory.columns'

const STOCK_STATES = [
  { value: 'available', label: 'Disponible' },
  { value: 'reserved', label: 'Reservado' },
  { value: 'out_of_stock', label: 'Sin unidades' },
] as const

const CATALOG_STATUSES = [
  { value: 'active', label: 'Activo' },
  { value: 'inactive', label: 'Inactivo' },
  { value: 'archived', label: 'Archivado' },
] as const

/** Mirrors `SORTABLE_FIELDS` in the inventory selectors. */
const SORTABLE_COLUMNS = new Set([
  'name',
  'available',
  'onHand',
  'salePrice',
  'createdAt',
])

function readList(params: URLSearchParams, key: string): string[] {
  const raw = params.get(key)
  return raw ? raw.split(',').filter(Boolean) : []
}

function mobileStatusFilterValue(
  stockStates: string[],
  catalogStatuses: string[],
): string {
  if (stockStates.length === 1 && catalogStatuses.length === 0) {
    return `stock:${stockStates[0]}`
  }
  if (catalogStatuses.length === 1 && stockStates.length === 0) {
    return `estado:${catalogStatuses[0]}`
  }
  return ''
}

function toggleValue(values: string[], value: string): string[] {
  return values.includes(value)
    ? values.filter((item) => item !== value)
    : [...values, value]
}

function loadVisibility(): ColumnVisibilityState {
  try {
    const raw = window.localStorage.getItem(VISIBILITY_STORAGE_KEY)
    const stored = raw ? (JSON.parse(raw) as ColumnVisibilityState) : {}
    // Optional metadata column: off until the shop turns it on.
    return { createdAt: false, ...stored }
  } catch {
    return { createdAt: false }
  }
}

function StockChips({ product }: { product: ProductRow }) {
  const { available, reserved, activeFulfilment } = product.stock
  return (
    <div className="stock-chips">
      {available > 0 ? (
        <StatusChip status="available" label={`Disponible ${available}`} />
      ) : (
        <StatusChip status="error" label="Sin unidades disponibles" />
      )}
      {reserved > 0 ? (
        <StatusChip status="reserved" label={`Reservado ${reserved}`} />
      ) : null}
      {activeFulfilment > 0 ? (
        <StatusChip status="pending" label={`En proceso ${activeFulfilment}`} />
      ) : null}
      {product.catalogStatus !== 'active' ? (
        <StatusChip
          status="coming_soon"
          label={catalogStatusLabels[product.catalogStatus] ?? product.catalogStatus}
        />
      ) : null}
    </div>
  )
}

function buildColumns(
  customFields: CustomField[],
  onAdjust: (product: ProductRow) => void,
  onSell: (product: ProductRow) => void,
): ColumnDef<typeof features, ProductRow, unknown>[] {
  const base: ColumnDef<typeof features, ProductRow, unknown>[] = [
    {
      id: 'name',
      header: 'Producto',
      accessorFn: (row) => row.name,
      enableHiding: false,
      cell: ({ row }) => (
        <div className="product-cell">
          <div className="product-cell__identity">
            <span className="product-thumb" aria-hidden="true">
              {row.original.primaryImage ? (
                <AuthenticatedImage
                  src={row.original.primaryImage.thumbnailUrl}
                  alt=""
                  className="product-thumb__image"
                />
              ) : null}
            </span>
            <div className="product-cell__copy">
              <Link to={`/app/inventario/${row.original.id}`}>{row.original.name}</Link>
              <StockChips product={row.original} />
            </div>
          </div>
        </div>
      ),
    },
    {
      id: 'brand',
      header: 'Marca',
      accessorFn: (row) => row.brand,
      cell: ({ row }) => row.original.brand || '—',
    },
    {
      id: 'description',
      header: 'Descripción',
      accessorFn: (row) => row.description,
      meta: { cellClassName: 'cell-text-column' },
      cell: ({ row }) =>
        row.original.description ? (
          <ClampedText>{row.original.description}</ClampedText>
        ) : (
          '—'
        ),
    },
    {
      id: 'available',
      header: 'Disponible',
      accessorFn: (row) => row.stock.available,
      cell: ({ row }) => formatQuantity(row.original.stock.available),
    },
    {
      id: 'reserved',
      header: 'Reservado',
      accessorFn: (row) => row.stock.reserved,
      cell: ({ row }) => formatQuantity(row.original.stock.reserved),
    },
    {
      id: 'onHand',
      header: 'Total',
      accessorFn: (row) => row.stock.onHand,
      cell: ({ row }) => formatQuantity(row.original.stock.onHand),
    },
    {
      id: 'sale_price',
      header: 'Precio venta ref.',
      accessorFn: (row) => row.salePrice,
      cell: ({ row }) => formatPrice(row.original.salePrice),
    },
    {
      id: 'purchase_price',
      header: 'Precio compra ref.',
      accessorFn: (row) => row.purchasePrice,
      cell: ({ row }) => formatPrice(row.original.purchasePrice),
    },
    {
      id: 'createdAt',
      header: 'Fecha de creación',
      accessorFn: (row) => row.createdAt,
      cell: ({ row }) => formatDate(row.original.createdAt),
    },
  ]

  const dynamic: ColumnDef<typeof features, ProductRow, unknown>[] = customFields.map(
    (field) => ({
      id: `custom:${field.key}`,
      header: field.label,
      accessorFn: (row: ProductRow) => row.extraAttributes[field.key],
      meta: isLongTextField(field) ? { cellClassName: 'cell-text-column' } : undefined,
      cell: ({ row }) => {
        const value = formatAttribute(row.original.extraAttributes[field.key])
        if (isLongTextField(field) && value !== '—') {
          return <ClampedText>{value}</ClampedText>
        }
        return value
      },
    }),
  )

  const actions: ColumnDef<typeof features, ProductRow, unknown> = {
    id: 'actions',
    header: 'Acciones',
    enableHiding: false,
    meta: { cellClassName: 'cell-actions-sticky' },
    cell: ({ row }) => {
      const product = row.original
      const sellable = canGenerateSale(product)
      return (
        <div className="row-actions">
          <div className="row-actions__identity">
            <Link to={`/app/inventario/${product.id}`}>{product.name}</Link>
          </div>
          <div className="row-actions__buttons">
            <button
              className="button button--primary button--compact"
              type="button"
              disabled={!sellable}
              title={
                sellable
                  ? 'Generar una venta individual de este producto'
                  : 'Requiere producto activo, stock disponible y precio de venta'
              }
              onClick={() => onSell(product)}
            >
              Venta Individual
            </button>
            <button
              className="button button--secondary button--compact"
              type="button"
              onClick={() => onAdjust(product)}
            >
              Ajustar stock
            </button>
          </div>
        </div>
      )
    },
  }

  return [...base, ...dynamic, actions]
}

export function InventoryListPage() {
  const viewer = useOutletContext<ViewerPayload>()
  const [params, setParams] = useSearchParams()
  const [expanded, setExpanded] = useState<string | null>(null)
  const [adjusting, setAdjusting] = useState<ProductRow | null>(null)
  const [selling, setSelling] = useState<ProductRow | null>(null)
  const [showColumnDialog, setShowColumnDialog] = useState(false)
  const [columnVisibility, setColumnVisibility] =
    useState<ColumnVisibilityState>(loadVisibility)

  useEffect(() => {
    window.localStorage.setItem(VISIBILITY_STORAGE_KEY, JSON.stringify(columnVisibility))
  }, [columnVisibility])

  const search = params.get('q') ?? ''
  const stockStates = readList(params, 'stock')
  const catalogStatuses = readList(params, 'estado')
  const sort = params.get('orden') ?? 'name'
  const descending = params.get('desc') === '1'
  const cursor = params.get('cursor')
  const activeFilters = stockStates.length + catalogStatuses.length + (search ? 1 : 0)

  function updateParams(mutate: (next: URLSearchParams) => void) {
    const next = new URLSearchParams(params)
    mutate(next)
    // Any filter change invalidates the cursor: keyset pages are not comparable.
    next.delete('cursor')
    setParams(next, { replace: true })
    setExpanded(null)
  }

  const schema = useQuery({
    queryKey: inventoryKeys.schema(false),
    queryFn: () => fetchInventorySchema(false),
    staleTime: 10 * 60_000,
  })

  // React Query hashes the key structurally, so rebuilding these objects on
  // every render is safe and keeps the URL as the single source of truth.
  const queryVariables = {
    filter: {
      search: search || null,
      stockStates: stockStates.length ? stockStates : null,
      catalogStatuses: catalogStatuses.length ? catalogStatuses : null,
      includeArchived: catalogStatuses.includes('archived'),
    },
    sort: SORTABLE_COLUMNS.has(sort) ? sort : 'name',
    descending,
    first: PAGE_SIZE,
    after: cursor,
  }

  const products = useQuery({
    queryKey: inventoryKeys.products(queryVariables),
    queryFn: () => fetchProducts(queryVariables),
    placeholderData: keepPreviousData,
  })

  const visibleFields = useMemo(
    () => (schema.data?.fields ?? []).filter((field) => field.isVisible),
    [schema.data],
  )

  const rows = products.data?.products ?? []
  const columns = useMemo(
    () => buildColumns(visibleFields, setAdjusting, setSelling),
    [visibleFields],
  )

  const table = useTable({
    features,
    columns,
    data: rows,
    getRowId: (row) => row.id,
    state: { columnVisibility },
    onColumnVisibilityChange: setColumnVisibility,
  })

  const headerColumnCount = table.getVisibleLeafColumns().length + 1
  const canManageSchema = viewer.membership.permissions.manageInventorySchema
  const hasFilters = activeFilters > 0

  return (
    <div className="inventory-page">
      <div className="inventory-page__chrome">
        <header className="page-heading page-heading--split">
          <div>
            <p className="eyebrow">{viewer.inventory.name}</p>
            <h1>Inventario</h1>
            <p>
              {products.isPending
                ? 'Cargando productos…'
                : `${formatQuantity(products.data?.totalCount ?? 0)} productos en catálogo`}
            </p>
          </div>
          <div className="page-heading__actions">
            <Link className="button button--primary" to="/app/ventas/nueva">
              Venta de múltiples artículos
            </Link>
            <Link className="button button--secondary" to="/app/inventario/nuevo">
              Agregar producto
            </Link>
            <Link
              className="button button--secondary hide-on-mobile"
              to="/app/inventario/importar"
            >
              Importar
            </Link>
            <Link
              className="button button--secondary hide-on-mobile"
              to={`/app/inventario/exportaciones?${params.toString()}`}
            >
              Exportar
            </Link>
          </div>
        </header>

        <section className="inventory-toolbar" aria-label="Búsqueda y filtros">
          <details className="inventory-settings">
            <summary>Configuración del inventario</summary>
            <div className="inventory-settings__panel">
              {schema.data ? (
                <section aria-labelledby="inventory-alerts-heading">
                  <h2 id="inventory-alerts-heading">Alertas de stock</h2>
                  <InventoryThresholdSetting current={schema.data.lowStockThreshold} />
                </section>
              ) : null}

              <section aria-labelledby="inventory-columns-heading">
                <h2 id="inventory-columns-heading">Columnas</h2>
                <p>
                  Marca y Descripción son datos del producto: se activan aquí, no se crean
                  como columna adicional.
                </p>
                <div className="inventory-settings__columns">
                  {table.getAllLeafColumns().map((column) => (
                    <label key={column.id}>
                      <input
                        type="checkbox"
                        checked={column.getIsVisible()}
                        disabled={!column.getCanHide()}
                        onChange={column.getToggleVisibilityHandler()}
                      />
                      {typeof column.columnDef.header === 'string'
                        ? column.columnDef.header
                        : column.id}
                    </label>
                  ))}
                </div>
                {canManageSchema ? (
                  <button
                    className="button button--secondary button--compact"
                    type="button"
                    onClick={() => setShowColumnDialog(true)}
                  >
                    Agregar columna
                  </button>
                ) : null}
              </section>
            </div>
          </details>

          <SearchField
            value={search}
            label="Buscar productos"
            placeholder="Buscar producto por nombre…"
            onChange={(value) =>
              updateParams((next) => {
                if (value) next.set('q', value)
                else next.delete('q')
              })
            }
          />

          <div className="inventory-toolbar__row">
            <label className="sr-only" htmlFor="inventory-sort">
              Ordenar por
            </label>
            <select
              id="inventory-sort"
              value={`${sort}:${descending ? 'desc' : 'asc'}`}
              onChange={(event) => {
                const [nextSort, direction] = event.target.value.split(':')
                updateParams((next) => {
                  next.set('orden', nextSort)
                  if (direction === 'desc') next.set('desc', '1')
                  else next.delete('desc')
                })
              }}
            >
              <option value="name:asc">Nombre (A-Z)</option>
              <option value="name:desc">Nombre (Z-A)</option>
              <option value="available:desc">Más disponibles</option>
              <option value="available:asc">Menos disponibles</option>
              <option value="salePrice:desc">Precio de venta mayor</option>
              <option value="createdAt:desc">Más recientes</option>
            </select>

            <label className="sr-only" htmlFor="inventory-status-filter">
              Filtrar por estado
            </label>
            <select
              id="inventory-status-filter"
              className="inventory-status-select"
              value={mobileStatusFilterValue(stockStates, catalogStatuses)}
              onChange={(event) => {
                const value = event.target.value
                updateParams((next) => {
                  next.delete('stock')
                  next.delete('estado')
                  if (value.startsWith('stock:')) {
                    next.set('stock', value.slice('stock:'.length))
                  } else if (value.startsWith('estado:')) {
                    next.set('estado', value.slice('estado:'.length))
                  }
                })
              }}
            >
              <option value="">Todos los estados</option>
              <optgroup label="Stock">
                {STOCK_STATES.map((state) => (
                  <option key={state.value} value={`stock:${state.value}`}>
                    {state.label}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Catálogo">
                {CATALOG_STATUSES.map((status) => (
                  <option key={status.value} value={`estado:${status.value}`}>
                    {status.label}
                  </option>
                ))}
              </optgroup>
            </select>

            <div className="chip-row" role="group" aria-label="Filtros de inventario">
              {STOCK_STATES.map((state) => {
                const active = stockStates.includes(state.value)
                return (
                  <button
                    key={state.value}
                    type="button"
                    className={`filter-chip ${active ? 'filter-chip--active' : ''}`}
                    aria-pressed={active}
                    onClick={() =>
                      updateParams((next) => {
                        const values = toggleValue(stockStates, state.value)
                        if (values.length) next.set('stock', values.join(','))
                        else next.delete('stock')
                      })
                    }
                  >
                    {state.label}
                  </button>
                )
              })}
              {CATALOG_STATUSES.map((status) => {
                const active = catalogStatuses.includes(status.value)
                return (
                  <button
                    key={status.value}
                    type="button"
                    className={`filter-chip ${active ? 'filter-chip--active' : ''}`}
                    aria-pressed={active}
                    onClick={() =>
                      updateParams((next) => {
                        const values = toggleValue(catalogStatuses, status.value)
                        if (values.length) next.set('estado', values.join(','))
                        else next.delete('estado')
                      })
                    }
                  >
                    {status.label}
                  </button>
                )
              })}
            </div>
          </div>
        </section>

        {products.isError ? (
          <div className="form-message form-message--error" role="alert">
            <strong>No pudimos cargar el inventario</strong>
            <span>
              {products.error instanceof TendaApiError
                ? products.error.message
                : 'Revisa tu conexión e inténtalo nuevamente.'}
            </span>
            <button
              className="button button--secondary"
              type="button"
              onClick={() => void products.refetch()}
            >
              Reintentar
            </button>
          </div>
        ) : null}

        {!products.isPending && !products.isError && rows.length === 0 ? (
          hasFilters ? (
            <EmptyState
              title="Sin resultados"
              description="Ningún producto coincide con la búsqueda y los filtros aplicados."
              action={
                <button
                  className="button button--secondary"
                  type="button"
                  onClick={() => setParams(new URLSearchParams(), { replace: true })}
                >
                  Limpiar filtros
                </button>
              }
            />
          ) : (
            <EmptyState
              title="Aún no tienes productos"
              description="Crea tu primer producto para llevar control de disponibilidad y movimientos."
              action={
                <Link className="button button--primary" to="/app/inventario/nuevo">
                  Crear producto
                </Link>
              }
            />
          )
        ) : null}
      </div>

      {products.isPending ? (
        <div className="table-skeleton" aria-live="polite" aria-busy="true">
          <span className="sr-only">Cargando productos…</span>
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} />
          ))}
        </div>
      ) : null}

      {!products.isPending && rows.length > 0 ? (
        <div className="table-wrapper">
          <table className="data-table">
            <thead>
              {table.getHeaderGroups().map((headerGroup) => (
                <tr key={headerGroup.id}>
                  <th scope="col" className="data-table__toggle">
                    <span className="sr-only">N.º y desglose</span>
                  </th>
                  {headerGroup.headers.map((header) => (
                    <th
                      key={header.id}
                      scope="col"
                      className={columnClassName(header.column.columnDef.meta)}
                    >
                      <table.FlexRender header={header} />
                    </th>
                  ))}
                </tr>
              ))}
            </thead>
            <tbody>
              {table.getRowModel().rows.map((row, rowIndex) => {
                const isExpanded = expanded === row.original.id
                const rowNumber = rowIndex + 1
                return (
                  <Fragment key={row.id}>
                    <tr>
                      <td className="data-table__toggle">
                        <div className="data-table__toggle-stack">
                          <span
                            className="data-table__row-number"
                            aria-label={`Producto ${rowNumber} de ${formatQuantity(products.data?.totalCount ?? rows.length)}`}
                          >
                            {rowNumber}
                          </span>
                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            aria-controls={`breakdown-${row.original.id}`}
                            aria-label={`${isExpanded ? 'Contraer' : 'Expandir'} desglose de ${row.original.name}`}
                            onClick={() =>
                              setExpanded(isExpanded ? null : row.original.id)
                            }
                          >
                            {isExpanded ? '⌄' : '›'}
                          </button>
                        </div>
                      </td>
                      {row.getVisibleCells().map((cell) => (
                        <td
                          key={cell.id}
                          className={columnClassName(cell.column.columnDef.meta)}
                        >
                          <table.FlexRender cell={cell} />
                        </td>
                      ))}
                    </tr>
                    {isExpanded ? (
                      <tr id={`breakdown-${row.original.id}`}>
                        <td colSpan={headerColumnCount}>
                          <ProductRowExpansion
                            productId={row.original.id}
                            productName={row.original.name}
                          />
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      {products.data?.hasNextPage ? (
        <div className="table-pagination">
          <button
            className="button button--secondary"
            type="button"
            disabled={products.isFetching}
            onClick={() => {
              const next = new URLSearchParams(params)
              next.set('cursor', products.data.endCursor)
              setParams(next, { replace: false })
              setExpanded(null)
            }}
          >
            {products.isFetching ? 'Cargando…' : 'Ver más productos'}
          </button>
        </div>
      ) : null}

      {adjusting ? (
        <StockAdjustDialog product={adjusting} onClose={() => setAdjusting(null)} />
      ) : null}
      {selling ? (
        <GenerateSaleDialog
          product={selling}
          hasBankDetails={organisationHasBankDetails(viewer.organisation)}
          bankAccounts={viewer.organisation.bankAccounts ?? []}
          onClose={() => setSelling(null)}
        />
      ) : null}
      {showColumnDialog ? (
        <CustomFieldDialog onClose={() => setShowColumnDialog(false)} />
      ) : null}
    </div>
  )
}
