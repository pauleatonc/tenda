import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ViewerPayload } from '../../auth/api'
import { ApplicationShell } from '../AppShell'

const { getViewer, fetchOrganisationBilling } = vi.hoisted(() => ({
  getViewer: vi.fn(),
  fetchOrganisationBilling: vi.fn(),
}))

vi.mock('../../auth/api', async () => {
  const actual = await vi.importActual<typeof import('../../auth/api')>('../../auth/api')
  return { ...actual, getViewer, logout: vi.fn() }
})

vi.mock('../../billing/api', () => ({
  billingKeys: { organisation: () => ['billing', 'organisation'] },
  fetchOrganisationBilling: (...args: unknown[]) => fetchOrganisationBilling(...args),
}))

vi.mock('../../analytics', () => ({
  getAnalytics: () => ({
    setUser: vi.fn(),
    setUserProperties: vi.fn(),
  }),
}))

function makeViewer(isStaff: boolean): ViewerPayload {
  return {
    viewer: {
      id: 'user-1',
      email: 'ana@tenda.cl',
      emailVerified: true,
      isStaff,
      profile: {
        id: 'profile-1',
        fullName: 'Ana Pérez',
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
      businessEmail: 'ana@tenda.cl',
      address: '',
      description: '',
      logoUrl: null,
      hasBankDetails: false,
    },
    inventory: { id: 'inv-1', name: 'Principal' },
    membership: {
      id: 'membership-1',
      role: 'owner',
      roleLabel: 'titular',
      permissions: {
        viewFinancials: true,
        manageMembers: true,
        manageSensitiveConfiguration: true,
        manageInventorySchema: true,
      },
    },
  }
}

function renderShell() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/app']}>
        <Routes>
          <Route path="/app" element={<ApplicationShell />}>
            <Route index element={<div>Inicio</div>} />
            <Route path="plataforma" element={<div>Plataforma</div>} />
            <Route path="cuenta/perfil" element={<div>Perfil</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('ApplicationShell mobile Más nav', () => {
  beforeEach(() => {
    getViewer.mockReset()
    fetchOrganisationBilling.mockReset()
    fetchOrganisationBilling.mockResolvedValue({ needsPlanSelection: false })
  })

  it('abre Más con secciones de Cuenta y sin Plataforma para no staff', async () => {
    getViewer.mockResolvedValue(makeViewer(false))
    renderShell()

    expect(await screen.findByRole('button', { name: 'Más' })).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Aplicación' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Más' }))

    const menu = document.getElementById('mobile-more-menu')
    expect(menu).not.toBeNull()
    expect(within(menu!).getByText('Cuenta')).toBeInTheDocument()
    expect(
      within(menu!).getByRole('link', { name: 'Perfil empresa' }),
    ).toBeInTheDocument()
    expect(
      within(menu!).queryByRole('link', { name: 'Plataforma' }),
    ).not.toBeInTheDocument()
  })

  it('incluye Plataforma dentro de Más cuando el viewer es staff', async () => {
    getViewer.mockResolvedValue(makeViewer(true))
    renderShell()

    const more = await screen.findByRole('button', { name: 'Más' })
    await userEvent.click(more)

    const menu = document.getElementById('mobile-more-menu')
    expect(menu).not.toBeNull()
    expect(within(menu!).getByRole('link', { name: 'Plataforma' })).toHaveAttribute(
      'href',
      '/app/plataforma',
    )
    expect(
      within(menu!).getByRole('link', { name: 'Perfil empresa' }),
    ).toBeInTheDocument()
  })
})
