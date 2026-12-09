import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Link, router } from 'expo-router'
import { useEffect, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextStyle,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import { MobileEmptyState } from '../../../components/app-ui'
import { AuthImage } from '../../../components/auth-image'
import { PrimaryButton, colors } from '../../../components/auth-ui'
import { GenerateSaleSheet } from '../../../components/generate-sale-sheet'
import { InventoryChip, Sheet } from '../../../components/inventory-ui'
import { StockAdjustSheet } from '../../../components/stock-adjust-sheet'
import { canGenerateSale } from '../../../lib/can-generate-sale'
import { MobileApiError } from '../../../lib/auth-api'
import { billingKeys, fetchOrganisationBilling } from '../../../lib/billing-api'
import {
  catalogStatusLabels,
  formatAttribute,
  formatPrice,
  formatQuantity,
} from '../../../lib/format'
import {
  fetchInventorySchema,
  fetchProductBreakdown,
  fetchProducts,
  inventoryKeys,
  type CustomField,
  type ProductCard,
} from '../../../lib/inventory-api'

const PAGE_SIZE = 20
const DESCRIPTION_LINE_HEIGHT = 20
const DESCRIPTION_MAX_LINES = 2
const FADE_STOPS = [0, 0.12, 0.3, 0.52, 0.72, 0.9]

function isLongTextField(field: CustomField): boolean {
  return field.fieldType === 'short_text'
}

function FadingClampedText({
  children,
  style,
}: {
  children: string
  style?: StyleProp<TextStyle>
}) {
  const [showFade, setShowFade] = useState(false)

  return (
    <View
      style={[
        styles.textClamp,
        { maxHeight: DESCRIPTION_LINE_HEIGHT * DESCRIPTION_MAX_LINES },
      ]}
    >
      <Text
        style={[style, { lineHeight: DESCRIPTION_LINE_HEIGHT }]}
        onTextLayout={(event) => {
          const next = event.nativeEvent.lines.length > DESCRIPTION_MAX_LINES
          setShowFade((current) => (current === next ? current : next))
        }}
      >
        {children}
      </Text>
      {showFade ? (
        <View pointerEvents="none" style={styles.textClampFade}>
          {FADE_STOPS.map((opacity, index) => (
            <View key={index} style={[styles.textClampFadeStop, { opacity }]} />
          ))}
        </View>
      ) : null}
    </View>
  )
}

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

const SORTS = [
  { value: 'name', label: 'Nombre' },
  { value: 'available', label: 'Disponible' },
  { value: 'createdAt', label: 'Más recientes' },
] as const

const STATUS_FILTER_OPTIONS = [
  { value: '', label: 'Todos los estados' },
  ...STOCK_STATES.map((state) => ({
    value: `stock:${state.value}`,
    label: state.label,
  })),
  ...CATALOG_STATUSES.map((status) => ({
    value: `estado:${status.value}`,
    label: status.label,
  })),
] as const

function statusFilterValue(stockStates: string[], catalogStatuses: string[]): string {
  if (stockStates.length === 1 && catalogStatuses.length === 0) {
    return `stock:${stockStates[0]}`
  }
  if (catalogStatuses.length === 1 && stockStates.length === 0) {
    return `estado:${catalogStatuses[0]}`
  }
  return ''
}

/**
 * The breakdown is loaded only when the row is expanded, so browsing the list
 * never pulls every reservation of every product.
 */
function ProductBreakdown({ productId }: { productId: string }) {
  const breakdown = useQuery({
    queryKey: inventoryKeys.breakdown(productId),
    queryFn: () => fetchProductBreakdown(productId),
  })

  if (breakdown.isPending) {
    return <Text style={styles.muted}>Cargando desglose…</Text>
  }
  if (breakdown.isError) {
    return (
      <Pressable accessibilityRole="button" onPress={() => void breakdown.refetch()}>
        <Text style={styles.errorLink}>No pudimos cargar el desglose. Reintentar</Text>
      </Pressable>
    )
  }

  const data = breakdown.data
  return (
    <View style={styles.breakdown}>
      <View style={styles.breakdownRow}>
        <Text style={styles.breakdownLabel}>Unidades disponibles</Text>
        <Text style={styles.breakdownValue}>{formatQuantity(data.available)}</Text>
      </View>
      {data.lines.map((line) => (
        <View key={`${line.kind}-${line.referenceId}`} style={styles.breakdownRow}>
          <View style={styles.breakdownCopy}>
            <Text style={styles.breakdownLabel}>{line.label}</Text>
            <Text style={styles.muted}>
              {[line.buyerName, formatPrice(line.effectivePrice)]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          </View>
          <Text style={styles.breakdownValue}>{formatQuantity(line.quantity)}</Text>
        </View>
      ))}
      {!data.lines.length ? (
        <Text style={styles.muted}>No hay reservas ni ventas activas.</Text>
      ) : null}
    </View>
  )
}

function ProductListItem({
  product,
  textFields,
  expanded,
  onToggle,
  onAdjust,
  onSell,
}: {
  product: ProductCard
  textFields: CustomField[]
  expanded: boolean
  onToggle: () => void
  onAdjust: () => void
  onSell: () => void
}) {
  const { available, reserved, activeFulfilment } = product.stock
  const descriptions = textFields
    .map((field) => {
      const value = formatAttribute(product.extraAttributes[field.key])
      if (value === '—') return null
      return { key: field.key, label: field.label, value }
    })
    .filter(
      (item): item is { key: string; label: string; value: string } => item !== null,
    )

  return (
    <View style={styles.card}>
      <View style={styles.cardHead}>
        <Link href={`/inventario/${product.id}`} asChild>
          <Pressable accessibilityRole="link" style={styles.cardTitleArea}>
            <View style={styles.cardIdentity}>
              <View style={styles.productThumb} accessibilityElementsHidden>
                <AuthImage
                  uri={product.primaryImage?.thumbnailUrl}
                  style={styles.productThumbImage}
                />
              </View>
              <View style={styles.cardTitleCopy}>
                <Text style={styles.cardTitle}>{product.name}</Text>
                <Text style={styles.muted}>
                  {formatPrice(product.salePrice)} ·{' '}
                  {formatQuantity(product.stock.onHand)} en total
                </Text>
              </View>
            </View>
          </Pressable>
        </Link>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${expanded ? 'Contraer' : 'Expandir'} desglose de ${product.name}`}
          accessibilityState={{ expanded }}
          onPress={onToggle}
          style={styles.chevron}
        >
          <Text style={styles.chevronIcon}>{expanded ? '⌃' : '⌄'}</Text>
        </Pressable>
      </View>

      {descriptions.length ? (
        <View style={styles.attributeList}>
          {descriptions.map((item) => (
            <View key={item.key} style={styles.attributeRow}>
              <Text style={styles.attributeLabel}>{item.label}</Text>
              <FadingClampedText style={styles.attributeValue}>
                {item.value}
              </FadingClampedText>
            </View>
          ))}
        </View>
      ) : null}

      <View style={styles.chips}>
        {available > 0 ? (
          <InventoryChip
            tone="available"
            label={`Disponible ${formatQuantity(available)}`}
          />
        ) : (
          <InventoryChip tone="warning" label="Sin unidades disponibles" />
        )}
        {reserved > 0 ? (
          <InventoryChip
            tone="reserved"
            label={`Reservado ${formatQuantity(reserved)}`}
          />
        ) : null}
        {activeFulfilment > 0 ? (
          <InventoryChip
            tone="neutral"
            label={`En proceso ${formatQuantity(activeFulfilment)}`}
          />
        ) : null}
        {product.catalogStatus !== 'active' ? (
          <InventoryChip
            tone="neutral"
            label={catalogStatusLabels[product.catalogStatus] ?? product.catalogStatus}
          />
        ) : null}
      </View>

      {expanded ? <ProductBreakdown productId={product.id} /> : null}

      <View style={styles.cardActions}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !canGenerateSale(product) }}
          disabled={!canGenerateSale(product)}
          onPress={onSell}
          style={styles.secondaryAction}
        >
          <Text
            style={[
              styles.secondaryActionText,
              !canGenerateSale(product) ? styles.actionDisabled : null,
            ]}
          >
            Generar venta
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={onAdjust}
          style={styles.secondaryAction}
        >
          <Text style={styles.secondaryActionText}>Ajustar stock</Text>
        </Pressable>
      </View>
    </View>
  )
}

export default function InventoryScreen() {
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [stockStates, setStockStates] = useState<string[]>([])
  const [catalogStatuses, setCatalogStatuses] = useState<string[]>([])
  const [sort, setSort] = useState<string>('name')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [statusPickerOpen, setStatusPickerOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [adjusting, setAdjusting] = useState<ProductCard | null>(null)
  const [selling, setSelling] = useState<ProductCard | null>(null)

  function openCreate(origen?: 'variante' | 'asistida') {
    setCreateOpen(false)
    router.push(origen ? `/inventario/producto?origen=${origen}` : '/inventario/producto')
  }

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 300)
    return () => clearTimeout(timer)
  }, [search])

  const filter = useMemo(
    () => ({
      search: debouncedSearch || null,
      stockStates: stockStates.length ? stockStates : null,
      catalogStatuses: catalogStatuses.length ? catalogStatuses : null,
      includeArchived: catalogStatuses.includes('archived'),
    }),
    [debouncedSearch, stockStates, catalogStatuses],
  )

  const hasFilters =
    Boolean(debouncedSearch) || stockStates.length > 0 || catalogStatuses.length > 0

  const schema = useQuery({
    queryKey: inventoryKeys.schema(),
    staleTime: 10 * 60_000,
    queryFn: () => fetchInventorySchema(false),
  })

  const billing = useQuery({
    queryKey: billingKeys.organisation(),
    queryFn: fetchOrganisationBilling,
    staleTime: 60_000,
  })
  const aiAllowed = billing.data?.aiAssistedEnabled ?? false
  const canCreateProduct = billing.data?.canCreateProduct ?? true

  const textFields = useMemo(
    () =>
      (schema.data?.fields ?? []).filter(
        (field) => field.isVisible && isLongTextField(field),
      ),
    [schema.data],
  )

  const products = useInfiniteQuery({
    queryKey: inventoryKeys.products({ filter, sort }),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      fetchProducts({ filter, sort, first: PAGE_SIZE, after: pageParam }),
    getNextPageParam: (lastPage) =>
      lastPage.hasNextPage ? lastPage.endCursor : undefined,
    placeholderData: keepPreviousData,
  })

  const rows = useMemo(
    () => products.data?.pages.flatMap((page) => page.products) ?? [],
    [products.data],
  )
  const totalCount = products.data?.pages[0]?.totalCount ?? 0

  function clearFilters() {
    setSearch('')
    setDebouncedSearch('')
    setStockStates([])
    setCatalogStatuses([])
  }

  function applyStatusFilter(value: string) {
    setStockStates([])
    setCatalogStatuses([])
    if (value.startsWith('stock:')) {
      setStockStates([value.slice('stock:'.length)])
    } else if (value.startsWith('estado:')) {
      setCatalogStatuses([value.slice('estado:'.length)])
    }
    setStatusPickerOpen(false)
  }

  const selectedStatus = statusFilterValue(stockStates, catalogStatuses)
  const selectedStatusLabel =
    STATUS_FILTER_OPTIONS.find((option) => option.value === selectedStatus)?.label ??
    'Todos los estados'

  return (
    <SafeAreaView edges={['left', 'right']} style={styles.safeArea}>
      <View style={styles.header}>
        <View style={styles.headerRow}>
          <View style={styles.headerCopy}>
            <Text accessibilityRole="header" style={styles.title}>
              Inventario
            </Text>
            <Text style={styles.muted}>
              {products.isPending ? 'Cargando productos…' : `${totalCount} productos`}
            </Text>
          </View>
          <PrimaryButton
            label="Agregar"
            variant="secondary"
            onPress={() => setCreateOpen(true)}
          />
        </View>
        <PrimaryButton
          label="Venta de múltiples artículos"
          onPress={() => router.push('/ventas/nueva')}
        />

        <TextInput
          accessibilityLabel="Buscar productos"
          placeholder="Buscar productos"
          placeholderTextColor={colors.inkMuted}
          value={search}
          onChangeText={setSearch}
          style={styles.search}
          returnKeyType="search"
        />

        <Pressable
          accessibilityLabel="Filtrar por estado"
          accessibilityRole="button"
          onPress={() => setStatusPickerOpen(true)}
          style={styles.statusSelect}
        >
          <Text style={styles.statusSelectText}>{selectedStatusLabel}</Text>
          <Text style={styles.statusSelectChevron}>▾</Text>
        </Pressable>

        <View style={styles.chips}>
          <InventoryChip label="Filtros" onPress={() => setFiltersOpen(true)} />
          <InventoryChip
            label="Lotes y exportaciones"
            onPress={() => router.push('/inventario/operaciones')}
          />
        </View>
      </View>

      <FlatList
        data={rows}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl
            refreshing={products.isRefetching && !products.isFetchingNextPage}
            onRefresh={() => void products.refetch()}
            tintColor={colors.green}
          />
        }
        onEndReachedThreshold={0.4}
        onEndReached={() => {
          if (products.hasNextPage && !products.isFetchingNextPage) {
            void products.fetchNextPage()
          }
        }}
        renderItem={({ item }) => (
          <ProductListItem
            product={item}
            textFields={textFields}
            expanded={expandedId === item.id}
            onToggle={() =>
              setExpandedId((current) => (current === item.id ? null : item.id))
            }
            onAdjust={() => setAdjusting(item)}
            onSell={() => setSelling(item)}
          />
        )}
        ListEmptyComponent={
          products.isPending ? (
            <View style={styles.center}>
              <ActivityIndicator color={colors.green} />
              <Text style={styles.muted}>Cargando productos…</Text>
            </View>
          ) : products.isError ? (
            <MobileEmptyState
              title="No pudimos cargar el inventario"
              description={
                products.error instanceof MobileApiError
                  ? products.error.message
                  : 'Revisa tu conexión e inténtalo otra vez.'
              }
              action={
                <PrimaryButton
                  label="Reintentar"
                  onPress={() => void products.refetch()}
                />
              }
            />
          ) : hasFilters ? (
            <MobileEmptyState
              title="Sin resultados"
              description="Ningún producto coincide con la búsqueda o los filtros aplicados."
              action={<PrimaryButton label="Limpiar filtros" onPress={clearFilters} />}
            />
          ) : (
            <MobileEmptyState
              title="Aún no tienes productos"
              description="Crea el primero para ver disponibilidad, movimientos y alertas."
              action={
                <PrimaryButton
                  label="Crear producto"
                  onPress={() => setCreateOpen(true)}
                />
              }
            />
          )
        }
        ListFooterComponent={
          products.isFetchingNextPage ? (
            <View style={styles.center}>
              <ActivityIndicator color={colors.green} />
            </View>
          ) : null
        }
      />

      <Sheet
        visible={statusPickerOpen}
        title="Estado"
        description="Elige un filtro de stock o catálogo."
        onClose={() => setStatusPickerOpen(false)}
      >
        <View style={styles.statusOptions}>
          {STATUS_FILTER_OPTIONS.map((option) => (
            <Pressable
              key={option.value || 'all'}
              accessibilityRole="button"
              accessibilityState={{ selected: selectedStatus === option.value }}
              onPress={() => applyStatusFilter(option.value)}
              style={[
                styles.statusOption,
                selectedStatus === option.value ? styles.statusOptionSelected : null,
              ]}
            >
              <Text
                style={[
                  styles.statusOptionText,
                  selectedStatus === option.value
                    ? styles.statusOptionTextSelected
                    : null,
                ]}
              >
                {option.label}
              </Text>
            </Pressable>
          ))}
        </View>
      </Sheet>

      <Sheet
        visible={filtersOpen}
        title="Filtros"
        description="Se aplican al instante sobre la lista."
        onClose={() => setFiltersOpen(false)}
        footer={
          <>
            <View style={styles.footerItem}>
              <PrimaryButton label="Limpiar" variant="secondary" onPress={clearFilters} />
            </View>
            <View style={styles.footerItem}>
              <PrimaryButton
                label="Ver resultados"
                onPress={() => setFiltersOpen(false)}
              />
            </View>
          </>
        }
      >
        <Text style={styles.filterHeading}>Ordenar por</Text>
        <View style={styles.chips}>
          {SORTS.map((option) => (
            <InventoryChip
              key={option.value}
              label={option.label}
              selected={sort === option.value}
              onPress={() => setSort(option.value)}
            />
          ))}
        </View>
      </Sheet>

      <Sheet
        visible={createOpen}
        title="Agregar producto"
        description={
          canCreateProduct
            ? 'Elige cómo quieres registrar el producto.'
            : 'Llegaste al límite de productos de tu plan. Archiva o mejora el plan.'
        }
        onClose={() => setCreateOpen(false)}
      >
        <PrimaryButton
          label="Carga manual"
          disabled={!canCreateProduct}
          onPress={() => openCreate()}
        />
        <PrimaryButton
          label="Agregar variante a un producto existente"
          variant="secondary"
          disabled={!canCreateProduct}
          onPress={() => openCreate('variante')}
        />
        <PrimaryButton
          label={aiAllowed ? 'Creación asistida' : 'Creación asistida (plan Starter)'}
          variant="secondary"
          disabled={!canCreateProduct || !aiAllowed}
          onPress={() => {
            if (!aiAllowed) {
              setCreateOpen(false)
              router.push({ pathname: '/mas', params: { seccion: 'plan' } })
              return
            }
            openCreate('asistida')
          }}
        />
        {!aiAllowed ? (
          <PrimaryButton
            label="Ver planes"
            variant="secondary"
            onPress={() => {
              setCreateOpen(false)
              router.push({ pathname: '/mas', params: { seccion: 'plan' } })
            }}
          />
        ) : null}
      </Sheet>

      {adjusting ? (
        <StockAdjustSheet
          product={adjusting}
          visible
          onClose={() => setAdjusting(null)}
        />
      ) : null}
      {selling ? (
        <GenerateSaleSheet product={selling} visible onClose={() => setSelling(null)} />
      ) : null}
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  safeArea: { backgroundColor: colors.paper, flex: 1 },
  header: { gap: 14, paddingHorizontal: 20, paddingTop: 8 },
  headerRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 12,
    justifyContent: 'space-between',
  },
  headerCopy: { flex: 1, gap: 4 },
  title: { color: colors.ink, fontSize: 30, fontWeight: '800', letterSpacing: -1 },
  muted: { color: colors.inkSoft, fontSize: 14, lineHeight: 20 },
  search: {
    backgroundColor: colors.surface,
    borderColor: '#c9c6bc',
    borderRadius: 12,
    borderWidth: 1,
    color: colors.ink,
    fontSize: 16,
    minHeight: 50,
    paddingHorizontal: 14,
  },
  statusSelect: {
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderColor: '#c9c6bc',
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
    minHeight: 50,
    paddingHorizontal: 14,
  },
  statusSelectText: { color: colors.ink, flex: 1, fontSize: 16, fontWeight: '600' },
  statusSelectChevron: { color: colors.inkSoft, fontSize: 16, marginLeft: 8 },
  statusOptions: { gap: 8 },
  statusOption: {
    backgroundColor: colors.surface,
    borderColor: colors.line,
    borderRadius: 12,
    borderWidth: 1,
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  statusOptionSelected: {
    backgroundColor: '#e8f2ef',
    borderColor: colors.green,
  },
  statusOptionText: { color: colors.ink, fontSize: 15, fontWeight: '600' },
  statusOptionTextSelected: { color: colors.green, fontWeight: '800' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  list: { gap: 14, padding: 20, paddingBottom: 40 },
  center: { alignItems: 'center', gap: 10, paddingVertical: 24 },
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.line,
    borderRadius: 20,
    borderWidth: 1,
    gap: 12,
    padding: 18,
  },
  cardHead: { flexDirection: 'row', gap: 12, justifyContent: 'space-between' },
  cardTitleArea: { flex: 1, flexShrink: 1, minHeight: 44, minWidth: 0 },
  cardIdentity: { alignItems: 'flex-start', flexDirection: 'row', gap: 12, minWidth: 0 },
  cardTitleCopy: { flex: 1, flexShrink: 1, gap: 4, minWidth: 0 },
  productThumb: {
    backgroundColor: '#edf1ef',
    borderColor: colors.line,
    borderRadius: 10,
    borderWidth: 1,
    height: 52,
    overflow: 'hidden',
    width: 52,
  },
  productThumbImage: { height: '100%', width: '100%' },
  cardTitle: { color: colors.ink, flexShrink: 1, fontSize: 18, fontWeight: '800' },
  attributeList: { gap: 8, minWidth: 0 },
  attributeRow: { gap: 2, minWidth: 0 },
  attributeLabel: {
    color: colors.inkMuted,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  attributeValue: { color: colors.inkSoft, fontSize: 14 },
  textClamp: { overflow: 'hidden', position: 'relative', width: '100%' },
  textClampFade: {
    bottom: 0,
    height: DESCRIPTION_LINE_HEIGHT,
    left: 0,
    position: 'absolute',
    right: 0,
  },
  textClampFadeStop: { backgroundColor: colors.surface, flex: 1 },
  chevron: { alignItems: 'center', justifyContent: 'center', minHeight: 44, width: 44 },
  chevronIcon: { color: colors.inkSoft, fontSize: 20, fontWeight: '800' },
  breakdown: {
    backgroundColor: colors.paper,
    borderRadius: 14,
    gap: 10,
    padding: 14,
  },
  breakdownRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 12,
    justifyContent: 'space-between',
  },
  breakdownCopy: { flex: 1, gap: 2 },
  breakdownLabel: { color: colors.ink, fontSize: 14, fontWeight: '700' },
  breakdownValue: { color: colors.ink, fontSize: 15, fontWeight: '800' },
  errorLink: { color: colors.error, fontSize: 14, fontWeight: '700' },
  cardActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  secondaryAction: {
    alignItems: 'center',
    borderColor: colors.line,
    borderRadius: 12,
    borderWidth: 1,
    flex: 1,
    justifyContent: 'center',
    minHeight: 46,
  },
  secondaryActionText: { color: colors.green, fontSize: 14, fontWeight: '800' },
  actionDisabled: { color: colors.inkMuted },
  filterHeading: { color: colors.ink, fontSize: 15, fontWeight: '800' },
  footerItem: { flex: 1 },
})
