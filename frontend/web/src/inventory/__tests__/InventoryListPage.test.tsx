import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ViewerPayload } from '../../auth/api'
import { TendaApiError } from '../../lib/http'
import { InventoryListPage } from '../InventoryListPage'
import * as api from '../api'
import type { ProductRow } from '../api'

vi.mock('../api', async () => {
  const actual = await vi.importActual<typeof import('../api')>('../api')
  return {
    ...actual,
    fetchProducts: vi.fn(),
    fetchInventorySchema: vi.fn(),
    fetchProductBreakdown: vi.fn(),
  }
})

const mocked = vi.mocked(api)

function makeProduct(overrides: Partial<ProductRow> = {}): ProductRow {
  return {
    id: 'product-1',
    name: 'Velas de soya',
    brand: '',
    description: '',
    marketingDescription: '',
    catalogStatus: 'active',
    purchasePrice: '2000',
    salePrice: '5000',
    currency: 'CLP',
    extraAttributes: { aroma: 'Lavanda' },
    lowStockThreshold: null,
    effectiveLowStockThreshold: 5,
    archivedAt: null,
    createdAt: '2026-08-01T12:00:00Z',
    primaryImage: null,
    stock: { onHand: 12, reserved: 2, available: 10, activeFulfilment: 0 },
    ...overrides,
  }
}

function makeViewer(manageInventorySchema: boolean): ViewerPayload {
  return {
    viewer: {
      id: 'user-1',
      email: 'ana@tenda.cl',
      emailVerified: true,
      isStaff: false,
      profile: {
        id: 'profile-1',
        fullName: 'Ana',
        phone: '',
        locale: 'es-CL',
        photoUrl: null,
      },
    },
    organisation: {
      id: 'org-1',
      name: 'Taller Ana',
      timezone: 'America/Santiago',
      phone: '',
      businessEmail: '',
      address: '',
      description: '',
      logoUrl: null,
    },
    inventory: { id: 'inv-1', name: 'Inventario principal' },
    membership: {
      id: 'membership-1',
      role: manageInventorySchema ? 'owner' : 'operator',
      roleLabel: manageInventorySchema ? 'titular' : 'equipo',
      permissions: {
        viewFinancials: true,
        manageMembers: manageInventorySchema,
        manageSensitiveConfiguration: manageInventorySchema,
        manageInventorySchema,
      },
    },
  }
}

function renderPage(viewer: ViewerPayload, initialEntry = '/app/inventario') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  function Shell({ children }: { children?: ReactNode }) {
    return <>{children ?? <Outlet context={viewer} />}</>
  }
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/app" element={<Shell />}>
            <Route path="inventario" element={<InventoryListPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const emptySchema = {
  inventoryId: 'inv-1',
  name: 'Inventario principal',
  lowStockThreshold: 5,
  maxActiveFields: 15,
  fields: [],
}

describe('InventoryListPage', () => {
  beforeEach(() => {
    mocked.fetchInventorySchema.mockResolvedValue(emptySchema)
  })

  it('anuncia la carga y luego lista los productos con su disponibilidad', async () => {
    mocked.fetchProducts.mockResolvedValue({
      totalCount: 1,
      hasNextPage: false,
      endCursor: '',
      products: [
        makeProduct({
          primaryImage: {
            assetId: 'asset-1',
            url: '/api/v1/media/asset-1/content?variant=medium',
            thumbnailUrl: '/api/v1/media/asset-1/content?variant=thumbnail',
          },
        }),
      ],
    })

    renderPage(makeViewer(true))

    expect(screen.getAllByText('Cargando productos…').length).toBeGreaterThan(0)
    expect(
      (await screen.findAllByRole('link', { name: 'Velas de soya' })).length,
    ).toBeGreaterThan(0)
    expect(document.querySelector('.product-thumb')).toBeInTheDocument()
    expect(screen.getByLabelText('Producto 1 de 1')).toHaveTextContent('1')
    expect(screen.getByText('Disponible 10')).toBeInTheDocument()
    expect(screen.getByText('Reservado 2')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Venta Individual' })).toBeEnabled()
  })

  it('deshabilita generar venta sin stock, precio o catálogo activo', async () => {
    mocked.fetchProducts.mockResolvedValue({
      totalCount: 3,
      hasNextPage: false,
      endCursor: '',
      products: [
        makeProduct({
          id: 'no-stock',
          name: 'Sin stock',
          stock: { onHand: 0, reserved: 0, available: 0, activeFulfilment: 0 },
        }),
        makeProduct({ id: 'no-price', name: 'Sin precio', salePrice: null }),
        makeProduct({
          id: 'inactive',
          name: 'Inactivo',
          catalogStatus: 'inactive',
        }),
      ],
    })

    renderPage(makeViewer(true))
    await screen.findAllByRole('link', { name: 'Sin stock' })
    const buttons = screen.getAllByRole('button', { name: 'Venta Individual' })
    expect(buttons).toHaveLength(3)
    for (const button of buttons) {
      expect(button).toBeDisabled()
    }
  })

  it('ofrece crear el primer producto cuando el inventario está vacío', async () => {
    mocked.fetchProducts.mockResolvedValue({
      totalCount: 0,
      hasNextPage: false,
      endCursor: '',
      products: [],
    })

    renderPage(makeViewer(true))

    expect(await screen.findByText('Aún no tienes productos')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Crear producto' })).toBeInTheDocument()
  })

  it('distingue cero resultados de inventario vacío y permite limpiar filtros', async () => {
    mocked.fetchProducts.mockResolvedValue({
      totalCount: 0,
      hasNextPage: false,
      endCursor: '',
      products: [],
    })

    renderPage(makeViewer(true), '/app/inventario?q=taza&stock=available')

    expect(await screen.findByText('Sin resultados')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Limpiar filtros' }))
    expect(await screen.findByText('Aún no tienes productos')).toBeInTheDocument()
  })

  it('muestra un error reintentable cuando la consulta falla', async () => {
    mocked.fetchProducts.mockRejectedValue(
      new TendaApiError(
        {
          code: 'UNEXPECTED_ERROR',
          message: 'No fue posible consultar el inventario.',
          fieldErrors: {},
          correlationId: 'abc-123',
        },
        500,
      ),
    )

    renderPage(makeViewer(true))

    expect(
      await screen.findByText('No fue posible consultar el inventario.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument()
  })

  it('oculta la gestión de columnas a quien no administra el esquema', async () => {
    mocked.fetchProducts.mockResolvedValue({
      totalCount: 1,
      hasNextPage: false,
      endCursor: '',
      products: [makeProduct()],
    })

    renderPage(makeViewer(false))

    await screen.findAllByRole('link', { name: 'Velas de soya' })
    expect(screen.queryByRole('button', { name: 'Agregar columna' })).toBeNull()
  })

  it('agrupa alertas y columnas en la configuración del inventario', async () => {
    mocked.fetchProducts.mockResolvedValue({
      totalCount: 1,
      hasNextPage: false,
      endCursor: '',
      products: [makeProduct()],
    })

    renderPage(makeViewer(true))
    await screen.findAllByRole('link', { name: 'Velas de soya' })

    expect(screen.getByText('Configuración del inventario')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Columnas' })).toBeNull()
    expect(screen.getByRole('combobox', { name: 'Ordenar por' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Disponible' })).toBeInTheDocument()

    await userEvent.click(screen.getByText('Configuración del inventario'))

    expect(
      screen.getByLabelText('Se genera alerta cuando el stock disponible es menor a:'),
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Columnas' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Marca' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Descripción' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Fecha de creación' })).not.toBeChecked()
    expect(screen.getByRole('button', { name: 'Agregar columna' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('checkbox', { name: 'Fecha de creación' }))
    expect(screen.getByRole('checkbox', { name: 'Fecha de creación' })).toBeChecked()
    expect(
      screen.getByRole('columnheader', { name: 'Fecha de creación' }),
    ).toBeInTheDocument()
  })

  it('muestra columnas de texto corto con clamp para no romper la grilla', async () => {
    const longDescription =
      'Vela aromática de soya con notas de lavanda y vainilla, ideal para regalo y uso diario en espacios pequeños del hogar.'
    mocked.fetchInventorySchema.mockResolvedValue({
      ...emptySchema,
      fields: [
        {
          id: 'field-1',
          key: 'descripcion',
          label: 'Descripción',
          fieldType: 'short_text',
          helpText: '',
          isRequired: false,
          isVisible: true,
          isFilterable: false,
          isActive: true,
          position: 0,
          options: [],
        },
      ],
    })
    mocked.fetchProducts.mockResolvedValue({
      totalCount: 1,
      hasNextPage: false,
      endCursor: '',
      products: [makeProduct({ extraAttributes: { descripcion: longDescription } })],
    })

    renderPage(makeViewer(true))
    await screen.findAllByRole('link', { name: 'Velas de soya' })

    expect(
      screen
        .getAllByRole('columnheader', { name: 'Descripción' })
        .some((header) => header.classList.contains('cell-text-column')),
    ).toBe(true)
    const description = screen.getByText(longDescription)
    expect(description.closest('.cell-text-clamp')).not.toBeNull()
  })

  it('lleva a agregar producto por el chooser y ya no muestra el asistente suelto', async () => {
    mocked.fetchProducts.mockResolvedValue({
      totalCount: 1,
      hasNextPage: false,
      endCursor: '',
      products: [makeProduct()],
    })

    renderPage(makeViewer(true))
    await screen.findAllByRole('link', { name: 'Velas de soya' })

    expect(screen.getByRole('link', { name: 'Agregar producto' })).toHaveAttribute(
      'href',
      '/app/inventario/nuevo',
    )
    expect(screen.getByRole('link', { name: 'Agregar producto' })).toHaveClass(
      'button--secondary',
    )
    const groupSale = screen.getByRole('link', { name: 'Venta de múltiples artículos' })
    expect(groupSale).toHaveAttribute('href', '/app/ventas/nueva')
    expect(groupSale).toHaveClass('button--primary')
    expect(screen.queryByRole('button', { name: 'Agregar con asistente' })).toBeNull()
    expect(
      screen.queryByText('Próximamente: el asistente con foto aún no está disponible.'),
    ).not.toBeInTheDocument()
  })

  it('incluye el nombre del producto en la celda de acciones y oculta import/export en móvil', async () => {
    mocked.fetchProducts.mockResolvedValue({
      totalCount: 1,
      hasNextPage: false,
      endCursor: '',
      products: [makeProduct()],
    })

    renderPage(makeViewer(true))
    const nameLinks = await screen.findAllByRole('link', { name: 'Velas de soya' })
    expect(nameLinks.length).toBeGreaterThanOrEqual(2)
    expect(nameLinks.some((link) => link.closest('.row-actions__identity'))).toBe(true)
    expect(screen.queryByTitle('product-1')).not.toBeInTheDocument()

    expect(screen.getByRole('link', { name: 'Importar' })).toHaveClass('hide-on-mobile')
    expect(screen.getByRole('link', { name: 'Exportar' })).toHaveClass('hide-on-mobile')
    expect(screen.queryByRole('link', { name: 'Editar' })).not.toBeInTheDocument()
  })

  it('escribe un solo filtro de estado desde el select móvil', async () => {
    mocked.fetchProducts.mockResolvedValue({
      totalCount: 1,
      hasNextPage: false,
      endCursor: '',
      products: [makeProduct()],
    })

    renderPage(makeViewer(true), '/app/inventario?estado=active,inactive')
    await screen.findAllByRole('link', { name: 'Velas de soya' })

    const statusFilter = screen.getByRole('combobox', { name: 'Filtrar por estado' })
    await userEvent.selectOptions(statusFilter, 'stock:available')

    await waitFor(() => {
      expect(mocked.fetchProducts).toHaveBeenCalledWith(
        expect.objectContaining({
          filter: expect.objectContaining({
            stockStates: ['available'],
            catalogStatuses: null,
          }),
        }),
      )
    })
  })

  it('pagina con Anterior/Siguiente, rango visible y vuelta a la primera página', async () => {
    const pageOne = Array.from({ length: 25 }, (_, index) =>
      makeProduct({
        id: `product-${index + 1}`,
        name: `Producto ${index + 1}`,
      }),
    )
    const pageTwo = Array.from({ length: 5 }, (_, index) =>
      makeProduct({
        id: `product-${index + 26}`,
        name: `Producto ${index + 26}`,
      }),
    )

    mocked.fetchProducts.mockImplementation(async (variables) => {
      if (variables.after === 'cursor-page-1') {
        return {
          totalCount: 30,
          hasNextPage: false,
          endCursor: 'cursor-page-2',
          products: pageTwo,
        }
      }
      return {
        totalCount: 30,
        hasNextPage: true,
        endCursor: 'cursor-page-1',
        products: pageOne,
      }
    })

    renderPage(makeViewer(true))

    expect(await screen.findByText('30 productos en catálogo')).toBeInTheDocument()
    expect(screen.getByText('Mostrando 1–25 de 30')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Página anterior' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Página siguiente' })).toBeEnabled()

    await userEvent.click(screen.getByRole('button', { name: 'Página siguiente' }))

    await waitFor(() => {
      expect(mocked.fetchProducts).toHaveBeenCalledWith(
        expect.objectContaining({ after: 'cursor-page-1' }),
      )
    })
    expect(await screen.findByText('Mostrando 26–30 de 30')).toBeInTheDocument()
    expect(screen.getByLabelText('Producto 26 de 30')).toHaveTextContent('26')
    expect(screen.getByRole('button', { name: 'Página anterior' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Página siguiente' })).toBeDisabled()

    const callsBeforeBack = mocked.fetchProducts.mock.calls.length
    await userEvent.click(screen.getByRole('button', { name: 'Página anterior' }))

    await waitFor(() => {
      expect(mocked.fetchProducts.mock.calls.length).toBeGreaterThan(callsBeforeBack)
    })
    expect(mocked.fetchProducts.mock.calls.at(-1)?.[0]).toEqual(
      expect.objectContaining({ after: null }),
    )
    expect(await screen.findByText('Mostrando 1–25 de 30')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Página anterior' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Página siguiente' })).toBeEnabled()
  })

  it('expande el desglose anunciando aria-expanded y carga solo al abrir', async () => {
    mocked.fetchProducts.mockResolvedValue({
      totalCount: 1,
      hasNextPage: false,
      endCursor: '',
      products: [makeProduct()],
    })
    mocked.fetchProductBreakdown.mockResolvedValue({
      available: 10,
      totalCount: 1,
      pageInfo: { hasNextPage: false, endCursor: '' },
      lines: [
        {
          kind: 'reservation',
          label: 'Reserva #12',
          quantity: 2,
          effectivePrice: '4500',
          buyerName: 'Camila',
          status: 'reserved',
          referenceId: 'order-12',
        },
      ],
    })

    renderPage(makeViewer(true))
    await screen.findAllByRole('link', { name: 'Velas de soya' })
    expect(mocked.fetchProductBreakdown).not.toHaveBeenCalled()

    const toggle = screen.getByRole('button', {
      name: 'Expandir desglose de Velas de soya',
    })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')

    await userEvent.click(toggle)

    expect(
      await screen.findByRole('button', { name: 'Contraer desglose de Velas de soya' }),
    ).toHaveAttribute('aria-expanded', 'true')
    await waitFor(() => {
      expect(mocked.fetchProductBreakdown).toHaveBeenCalledWith('product-1')
    })
    expect(await screen.findByText('Reserva #12')).toBeInTheDocument()
  })
})
