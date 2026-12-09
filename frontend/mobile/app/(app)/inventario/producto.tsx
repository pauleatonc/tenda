import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { router, useLocalSearchParams } from 'expo-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import { PrimaryButton, StatusMessage, colors } from '../../../components/auth-ui'
import { CustomFieldSheet } from '../../../components/custom-field-sheet'
import { OptionRow, SectionCard, SheetField } from '../../../components/inventory-ui'
import { MobilePendingPhotoQueue } from '../../../components/product-media'
import { AnalyticsEvents, getAnalytics, markActivationFlag } from '../../../lib/analytics'
import { MobileApiError } from '../../../lib/auth-api'
import { catalogStatusLabels, formatPrice } from '../../../lib/format'
import { isOfflineError, newIdempotencyKey } from '../../../lib/graphql'
import { billingKeys, fetchOrganisationBilling } from '../../../lib/billing-api'
import {
  attachProductMedia,
  createProduct,
  fetchInventorySchema,
  fetchProductDetail,
  fetchProducts,
  invalidateInventoryCatalog,
  inventoryKeys,
  suggestProductDescriptionsFromImage,
  suggestProductsFromImage,
  updateProduct,
  type CustomField,
  type ProductCard,
  type ProductDescriptionOption,
  type ProductImageCandidate,
} from '../../../lib/inventory-api'
import { mapPool } from '../../../lib/mapPool'
import {
  pickProductImage,
  takeProductImage,
  uploadImageSearchPhoto,
  uploadProductImage,
  type PickedImage,
} from '../../../lib/mobile-upload'
import {
  productDraftEquals,
  suggestVariantName,
  type ProductIdentityDraft,
} from '../../../lib/product-draft'

function isBlank(value: string | undefined): boolean {
  return value === undefined || value.trim() === ''
}

/** Prices are CLP: integral, non-negative and `null` when left empty. */
function parsePrice(value: string): { ok: boolean; value: string | null } {
  if (isBlank(value)) return { ok: true, value: null }
  const numeric = Number(value.replace(',', '.'))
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
  return raw.trim()
}

function attributesFromDraft(
  fields: CustomField[],
  attributes: Record<string, string>,
): Record<string, unknown> {
  const extraAttributes: Record<string, unknown> = {}
  for (const field of fields) {
    const value = coerceAttribute(field, attributes[field.key] ?? '')
    if (value !== null) extraAttributes[field.key] = value
  }
  return extraAttributes
}

function identityFromProduct(product: ProductCard): ProductIdentityDraft {
  return {
    name: product.name,
    brand: product.brand,
    description: product.description,
    marketingDescription: product.marketingDescription,
    catalogStatus: product.catalogStatus,
    purchasePrice: product.purchasePrice,
    salePrice: product.salePrice,
    extraAttributes: product.extraAttributes,
  }
}

/**
 * V1-INV-03 on the phone: one column, one field per row and the keyboard that
 * matches each value. Creating a column never discards what is already typed.
 */
export default function ProductFormScreen() {
  const params = useLocalSearchParams<{ id?: string; origen?: string }>()
  const productId = typeof params.id === 'string' ? params.id : undefined
  const origin = typeof params.origen === 'string' ? params.origen : 'manual'
  const isEdit = Boolean(productId)
  const isVariant = !isEdit && origin === 'variante'
  const isAssisted = !isEdit && origin === 'asistida'
  const queryClient = useQueryClient()

  const [name, setName] = useState('')
  const [brand, setBrand] = useState('')
  const [description, setDescription] = useState('')
  const [marketingDescription, setMarketingDescription] = useState('')
  const [catalogStatus, setCatalogStatus] = useState('active')
  const [initialQuantity, setInitialQuantity] = useState('')
  const [purchasePrice, setPurchasePrice] = useState('')
  const [salePrice, setSalePrice] = useState('')
  const [attributes, setAttributes] = useState<Record<string, string>>({})
  const [errors, setErrors] = useState<Record<string, string | undefined>>({})
  const [apiError, setApiError] = useState<MobileApiError | null>(null)
  const [columnSheetOpen, setColumnSheetOpen] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey)
  const [suggestionKey, setSuggestionKey] = useState(newIdempotencyKey)
  const [photos, setPhotos] = useState<PickedImage[]>([])
  const [primaryPhotoUri, setPrimaryPhotoUri] = useState<string | null>(null)
  const [candidates, setCandidates] = useState<ProductImageCandidate[]>([])
  const [copyOptions, setCopyOptions] = useState<ProductDescriptionOption[]>([])
  const [assistedPhase, setAssistedPhase] = useState<
    'photo' | 'choose' | 'searching' | 'pick' | 'describing' | 'pick-copy' | 'form'
  >('photo')
  const [searchError, setSearchError] = useState<string | null>(null)
  const [pickerQuery, setPickerQuery] = useState('')
  const [debouncedPicker, setDebouncedPicker] = useState('')
  const [sourceProduct, setSourceProduct] = useState<ProductCard | null>(null)
  const [sourceIdentity, setSourceIdentity] = useState<ProductIdentityDraft | null>(null)

  const inputRefs = useRef<Record<string, TextInput | null>>({})

  const schema = useQuery({
    queryKey: inventoryKeys.schema(),
    queryFn: () => fetchInventorySchema(false),
  })

  const billing = useQuery({
    queryKey: billingKeys.organisation(),
    queryFn: fetchOrganisationBilling,
    staleTime: 60_000,
    enabled: !isEdit,
  })

  const product = useQuery({
    queryKey: inventoryKeys.product(productId ?? ''),
    queryFn: () => fetchProductDetail(productId ?? ''),
    enabled: isEdit,
  })

  useEffect(() => {
    if (!isAssisted || !billing.data) return
    if (!billing.data.aiAssistedEnabled) {
      router.replace({ pathname: '/mas', params: { seccion: 'plan' } })
    }
  }, [billing.data, isAssisted])

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedPicker(pickerQuery.trim()), 250)
    return () => clearTimeout(timer)
  }, [pickerQuery])

  const picker = useQuery({
    queryKey: inventoryKeys.products({ search: debouncedPicker }),
    queryFn: () =>
      fetchProducts({
        filter: { search: debouncedPicker || null },
        sort: 'name',
        first: 8,
      }),
    enabled: isVariant && !sourceProduct,
    placeholderData: keepPreviousData,
  })

  // Hydrate once when the product arrives; from then on the draft wins.
  const loaded = useRef(false)
  useEffect(() => {
    if (!isEdit || loaded.current || !product.data) return
    loaded.current = true
    const detail = product.data.product
    setName(detail.name)
    setBrand(detail.brand)
    setDescription(detail.description)
    setMarketingDescription(detail.marketingDescription)
    setCatalogStatus(detail.catalogStatus)
    setPurchasePrice(detail.purchasePrice ?? '')
    setSalePrice(detail.salePrice ?? '')
    setAttributes(
      Object.fromEntries(
        Object.entries(detail.extraAttributes).map(([key, value]) => [
          key,
          attributeToDraft(value),
        ]),
      ),
    )
  }, [isEdit, product.data])

  const fields = useMemo(
    () => (schema.data?.fields ?? []).filter((field) => field.isActive),
    [schema.data],
  )
  const activeCount = fields.length
  const maxActiveFields = schema.data?.maxActiveFields ?? 15

  function focusFirstError(nextErrors: Record<string, string | undefined>) {
    const order = ['name', 'initialQuantity', 'purchasePrice', 'salePrice']
    const dynamic = fields.map((field) => `extraAttributes.${field.key}`)
    const firstKey = [...order, ...dynamic].find((key) => nextErrors[key])
    if (firstKey) inputRefs.current[firstKey]?.focus()
  }

  function currentIdentity(): ProductIdentityDraft {
    return {
      name,
      brand,
      description,
      marketingDescription,
      catalogStatus,
      purchasePrice: parsePrice(purchasePrice).value,
      salePrice: parsePrice(salePrice).value,
      extraAttributes: attributesFromDraft(fields, attributes),
    }
  }

  function applySource(row: ProductCard) {
    setSourceProduct(row)
    setSourceIdentity(identityFromProduct(row))
    setName(row.name)
    setBrand(row.brand)
    setDescription(row.description)
    setMarketingDescription(row.marketingDescription)
    setCatalogStatus(row.catalogStatus)
    setPurchasePrice(row.purchasePrice ?? '')
    setSalePrice(row.salePrice ?? '')
    setAttributes(
      Object.fromEntries(
        Object.entries(row.extraAttributes).map(([key, value]) => [
          key,
          attributeToDraft(value),
        ]),
      ),
    )
    setDirty(true)
  }

  const save = useMutation({
    mutationFn: async () => {
      const extraAttributes = attributesFromDraft(fields, attributes)
      const purchase = parsePrice(purchasePrice)
      const sale = parsePrice(salePrice)
      if (isEdit && productId) {
        return updateProduct({
          productId,
          name: name.trim(),
          brand: brand.trim(),
          description: description.trim(),
          marketingDescription: marketingDescription.trim(),
          catalogStatus,
          purchasePrice: purchase.value,
          salePrice: sale.value,
          clearPurchasePrice: purchase.value === null,
          clearSalePrice: sale.value === null,
          extraAttributes,
        })
      }
      const created = await createProduct({
        name: name.trim(),
        brand: brand.trim(),
        description: description.trim(),
        marketingDescription: marketingDescription.trim(),
        catalogStatus,
        purchasePrice: purchase.value,
        salePrice: sale.value,
        initialQuantity: isBlank(initialQuantity) ? 0 : Number(initialQuantity),
        reason: 'Carga inicial',
        extraAttributes,
        idempotencyKey,
      })
      try {
        const assetIds = await mapPool(photos, 3, async (photo) => {
          if (!isAssisted && photo.assetId) return photo.assetId
          return uploadProductImage(photo)
        })
        const primaryIndex = Math.max(
          0,
          photos.findIndex((photo) => photo.uri === primaryPhotoUri),
        )
        for (const [index, assetId] of assetIds.entries()) {
          await attachProductMedia(created.product.id, assetId, index === primaryIndex)
        }
      } catch {
        // The product already exists; the detail gallery can retry the photos.
      }
      return created.product
    },
    onSuccess: (saved) => {
      invalidateInventoryCatalog(queryClient, saved.id)
      setDirty(false)
      if (!isEdit) {
        getAnalytics().track(AnalyticsEvents.productCreated, { mode: 'manual' })
        void markActivationFlag('product')
      }
      router.replace(isEdit ? `/inventario/${saved.id}` : '/inventario')
    },
    onError: (error: unknown) => {
      if (!(error instanceof MobileApiError)) {
        setApiError(null)
        return
      }
      setApiError(error)
      const fieldErrors = Object.fromEntries(
        Object.entries(error.fieldErrors).map(([field, messages]) => [
          field,
          messages[0],
        ]),
      )
      setErrors(fieldErrors)
      focusFirstError(fieldErrors)
      // A rejected submission gets a fresh key so a corrected retry is accepted.
      // Offline keeps the same key: nothing reached the server and nothing is queued.
      if (!isOfflineError(error)) setIdempotencyKey(newIdempotencyKey())
    },
  })

  function validate(): boolean {
    const nextErrors: Record<string, string | undefined> = {}
    if (isAssisted && photos.length === 0) {
      nextErrors.photos = 'Sube o toma una foto para continuar.'
    }
    if (isVariant && !sourceProduct) {
      nextErrors.source = 'Elige el producto que quieres copiar.'
    }
    if (isBlank(name)) nextErrors.name = 'Escribe el nombre del producto.'
    if (!parsePrice(purchasePrice).ok) {
      nextErrors.purchasePrice = 'Usa un monto entero en pesos, sin decimales.'
    }
    if (!parsePrice(salePrice).ok) {
      nextErrors.salePrice = 'Usa un monto entero en pesos, sin decimales.'
    }
    if (!isEdit && !isBlank(initialQuantity)) {
      const quantity = Number(initialQuantity)
      if (!Number.isInteger(quantity) || quantity < 0) {
        nextErrors.initialQuantity = 'Ingresa una cantidad entera de 0 o más.'
      }
    }
    for (const field of fields) {
      if (field.isRequired && isBlank(attributes[field.key])) {
        nextErrors[`extraAttributes.${field.key}`] = `Completa ${field.label}.`
      }
    }
    if (isVariant && sourceProduct && sourceIdentity) {
      if (productDraftEquals(currentIdentity(), sourceIdentity)) {
        nextErrors.variant = `Cambia al menos un dato respecto de ${sourceProduct.name}. Si el nombre queda igual, el inventario lo rechazará.`
      } else if (
        name.trim().toLocaleLowerCase('es-CL') ===
        sourceProduct.name.trim().toLocaleLowerCase('es-CL')
      ) {
        nextErrors.name = `Elige un nombre distinto. Sugerencia: ${suggestVariantName(sourceProduct.name, 'variante')}.`
      }
    }
    setErrors(nextErrors)
    const invalid = Object.keys(nextErrors).length > 0
    if (invalid) focusFirstError(nextErrors)
    return !invalid
  }

  function confirmLeave(go: () => void) {
    if (!dirty) {
      go()
      return
    }
    Alert.alert('Tienes cambios sin guardar', '¿Quieres salir y descartarlos?', [
      { text: 'Seguir editando', style: 'cancel' },
      { text: 'Salir', style: 'destructive', onPress: go },
    ])
  }

  function leave() {
    confirmLeave(() => router.back())
  }

  function leaveToInventory() {
    confirmLeave(() => router.replace('/inventario'))
  }

  function resetAssistedSearch() {
    setCandidates([])
    setCopyOptions([])
    setSearchError(null)
    setAssistedPhase('photo')
    setSuggestionKey(newIdempotencyKey())
  }

  function backToAssistedChoice() {
    setCandidates([])
    setCopyOptions([])
    setSearchError(null)
    setAssistedPhase('choose')
    setSuggestionKey(newIdempotencyKey())
  }

  async function runAssistedSearch(photo: PickedImage) {
    setAssistedPhase('searching')
    setSearchError(null)
    try {
      const assetId = photo.assetId ?? (await uploadImageSearchPhoto(photo))
      setPhotos((current) =>
        current.map((item) => (item.uri === photo.uri ? { ...item, assetId } : item)),
      )
      const result = await suggestProductsFromImage({
        assetId,
        idempotencyKey: suggestionKey,
      })
      setCandidates(result.candidates)
      setAssistedPhase('pick')
    } catch (error) {
      setSearchError(
        error instanceof MobileApiError
          ? error.message
          : 'No pudimos buscar productos similares. Completa la ficha a mano.',
      )
      setAssistedPhase('form')
      setSuggestionKey(newIdempotencyKey())
    }
  }

  async function runDescription(photo: PickedImage) {
    setAssistedPhase('describing')
    setSearchError(null)
    try {
      const assetId = photo.assetId ?? (await uploadImageSearchPhoto(photo))
      setPhotos((current) =>
        current.map((item) => (item.uri === photo.uri ? { ...item, assetId } : item)),
      )
      const result = await suggestProductDescriptionsFromImage({
        assetId,
        idempotencyKey: suggestionKey,
      })
      setCopyOptions(result.options)
      setAssistedPhase('pick-copy')
    } catch (error) {
      setSearchError(
        error instanceof MobileApiError
          ? error.message
          : 'No pudimos redactar una descripción. Completa la ficha a mano.',
      )
      setAssistedPhase('form')
      setSuggestionKey(newIdempotencyKey())
    }
  }

  function applyCandidate(candidate: ProductImageCandidate) {
    setName(candidate.name)
    setBrand('')
    setDescription('')
    setMarketingDescription('')
    setSalePrice(candidate.salePrice != null ? String(candidate.salePrice) : '')
    setPurchasePrice(
      candidate.purchasePrice != null ? String(candidate.purchasePrice) : '',
    )
    setAttributes((current) => {
      const next = { ...current }
      for (const [key, value] of Object.entries(candidate.extraAttributes)) {
        next[key] = attributeToDraft(value)
      }
      return next
    })
    setAssistedPhase('form')
    setDirty(true)
  }

  function applyDescription(option: ProductDescriptionOption) {
    setName(option.name)
    setBrand(option.brand)
    setDescription(option.description)
    setMarketingDescription(option.marketingDescription)
    setAttributes((current) => {
      const next = { ...current }
      for (const [key, value] of Object.entries(option.extraAttributes)) {
        next[key] = attributeToDraft(value)
      }
      return next
    })
    setAssistedPhase('form')
    setDirty(true)
  }

  async function addPhoto(from: 'library' | 'camera') {
    try {
      const image =
        from === 'camera' ? await takeProductImage() : await pickProductImage()
      if (!image) return
      const isFirstAssistedPhoto = isAssisted && photos.length === 0
      setPhotos((current) => [...current, image])
      setPrimaryPhotoUri((current) => current ?? image.uri)
      setDirty(true)
      if (isFirstAssistedPhoto) {
        setAssistedPhase('choose')
      }
    } catch (error) {
      Alert.alert(
        'No pudimos agregar la foto',
        error instanceof Error ? error.message : 'Inténtalo otra vez.',
      )
    }
  }

  function removePhoto(uri: string) {
    const remaining = photos.filter((item) => item.uri !== uri)
    setPhotos(remaining)
    setPrimaryPhotoUri((current) => {
      if (current !== uri) return current
      return remaining[0]?.uri ?? null
    })
    setDirty(true)
    if (isAssisted && remaining.length === 0) {
      resetAssistedSearch()
    }
  }

  if (isEdit && product.isPending) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <Text accessibilityLiveRegion="polite" style={styles.loading}>
          Cargando producto…
        </Text>
      </SafeAreaView>
    )
  }

  if (isEdit && !product.data) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.notFound}>
          <Text accessibilityRole="header" style={styles.title}>
            Producto no encontrado
          </Text>
          <Text style={styles.muted}>
            El producto no existe o pertenece a otra Tienda.
          </Text>
          <PrimaryButton
            label="Volver al inventario"
            onPress={() => router.replace('/inventario')}
          />
        </View>
      </SafeAreaView>
    )
  }

  const errorList = Object.values(errors).filter(Boolean) as string[]
  const showAssistedGate = isAssisted && photos.length === 0 && assistedPhase === 'photo'
  const showAssistedChoice = isAssisted && assistedPhase === 'choose'
  const showCandidates =
    isAssisted && (assistedPhase === 'searching' || assistedPhase === 'pick')
  const showCopyOptions =
    isAssisted && (assistedPhase === 'describing' || assistedPhase === 'pick-copy')
  const showForm =
    (!isVariant || Boolean(sourceProduct)) &&
    !showAssistedGate &&
    !showAssistedChoice &&
    !showCandidates &&
    !showCopyOptions
  const title = isEdit
    ? 'Editar producto'
    : isVariant
      ? 'Variante de un producto'
      : 'Nuevo producto'
  const lead = isEdit
    ? 'Editar no cambia el stock: los cambios de cantidad se registran como movimiento.'
    : isVariant
      ? 'Cambia al menos un dato. El nombre tiene que ser distinto al del producto original.'
      : isAssisted && assistedPhase === 'photo'
        ? 'Sube o toma una foto. Después eliges si buscamos un producto similar o redactamos la ficha.'
        : isAssisted && assistedPhase === 'choose'
          ? 'Elige cómo quieres usar la foto.'
          : isAssisted && assistedPhase === 'searching'
            ? 'Estamos buscando productos similares a tu foto.'
            : isAssisted && assistedPhase === 'pick'
              ? 'Elige el producto que más se parece. Puedes editarlo después.'
              : isAssisted && assistedPhase === 'describing'
                ? 'Estamos redactando opciones a partir de tu foto.'
                : isAssisted && assistedPhase === 'pick-copy'
                  ? 'Elige la descripción que más se parece. Puedes editarla después.'
                  : isAssisted
                    ? 'Revisa y completa los datos. La foto original se adjunta al guardar.'
                    : 'Registra el mínimo necesario. Puedes ampliar la ficha con columnas propias.'

  return (
    <SafeAreaView style={styles.safeArea}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.flex}
      >
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.heading}>
            <Text style={styles.eyebrow}>Inventario</Text>
            <Text accessibilityRole="header" style={styles.title}>
              {title}
            </Text>
            <Text style={styles.muted}>{lead}</Text>
            {isEdit ? (
              <PrimaryButton
                label="Volver al inventario"
                variant="secondary"
                onPress={leaveToInventory}
              />
            ) : null}
          </View>

          {errorList.length ? (
            <View accessibilityRole="alert" style={styles.summary}>
              <Text style={styles.summaryTitle}>Revisa estos datos</Text>
              {errorList.map((message) => (
                <Text key={message} style={styles.summaryItem}>
                  • {message}
                </Text>
              ))}
            </View>
          ) : null}
          {apiError ? <StatusMessage message={apiError.message} /> : null}
          {searchError && showForm ? <StatusMessage message={searchError} /> : null}

          {isVariant && !sourceProduct ? (
            <SectionCard title="Producto de origen">
              <SheetField
                label="Buscar producto existente"
                value={pickerQuery}
                onChangeText={setPickerQuery}
                placeholder="Buscar producto por nombre…"
              />
              {picker.isPending ? (
                <Text style={styles.muted}>Buscando productos…</Text>
              ) : null}
              {picker.data?.products.map((row) => (
                <Pressable
                  key={row.id}
                  accessibilityRole="button"
                  onPress={() => applySource(row)}
                  style={styles.sourceRow}
                >
                  <Text style={styles.sourceName}>{row.name}</Text>
                </Pressable>
              ))}
            </SectionCard>
          ) : null}

          {isVariant && sourceProduct ? (
            <Text style={styles.muted}>
              Partiendo de {sourceProduct.name}. Toca “Elegir otro” para cambiar.
            </Text>
          ) : null}

          {isVariant && sourceProduct ? (
            <PrimaryButton
              label="Elegir otro"
              variant="secondary"
              onPress={() => {
                setSourceProduct(null)
                setSourceIdentity(null)
              }}
            />
          ) : null}

          {showAssistedGate ? (
            <>
              <MobilePendingPhotoQueue
                photos={photos}
                primaryUri={primaryPhotoUri}
                required
                onAddFromLibrary={() => void addPhoto('library')}
                onAddFromCamera={() => void addPhoto('camera')}
                onRemove={removePhoto}
                onPrimaryChange={setPrimaryPhotoUri}
              />
              <PrimaryButton label="Cancelar" variant="secondary" onPress={leave} />
            </>
          ) : null}

          {showAssistedChoice ? (
            <>
              <MobilePendingPhotoQueue
                photos={photos}
                primaryUri={primaryPhotoUri}
                required
                onAddFromLibrary={() => void addPhoto('library')}
                onAddFromCamera={() => void addPhoto('camera')}
                onRemove={removePhoto}
                onPrimaryChange={setPrimaryPhotoUri}
              />
              <View style={styles.choiceActions}>
                <PrimaryButton
                  label="Generar descripción con IA"
                  onPress={() => {
                    const photo = photos[0]
                    if (photo) void runDescription(photo)
                  }}
                />
                <PrimaryButton
                  label="Buscar producto similar en la web con IA"
                  variant="secondary"
                  onPress={() => {
                    const photo = photos[0]
                    if (photo) void runAssistedSearch(photo)
                  }}
                />
                <PrimaryButton label="Cancelar" variant="secondary" onPress={leave} />
              </View>
            </>
          ) : null}

          {showCandidates ? (
            <>
              <MobilePendingPhotoQueue
                photos={photos}
                primaryUri={primaryPhotoUri}
                required
                onAddFromLibrary={() => void addPhoto('library')}
                onAddFromCamera={() => void addPhoto('camera')}
                onRemove={removePhoto}
                onPrimaryChange={setPrimaryPhotoUri}
              />
              {assistedPhase === 'searching' ? (
                <Text accessibilityLiveRegion="polite" style={styles.muted}>
                  Buscando productos similares…
                </Text>
              ) : (
                <SectionCard title="Productos similares">
                  {candidates.map((candidate) => (
                    <Pressable
                      key={`${candidate.name}-${candidate.sourceUrl}`}
                      accessibilityRole="button"
                      onPress={() => applyCandidate(candidate)}
                      style={styles.candidate}
                    >
                      {candidate.imageUrl ? (
                        <Image
                          source={{ uri: candidate.imageUrl }}
                          style={styles.candidateImage}
                        />
                      ) : (
                        <View style={[styles.candidateImage, styles.candidateMissing]}>
                          <Text style={styles.muted}>Sin foto del anuncio</Text>
                        </View>
                      )}
                      <View style={styles.candidateCopy}>
                        <Text style={styles.candidateName}>{candidate.name}</Text>
                        <Text style={styles.candidatePrice}>
                          {formatPrice(
                            candidate.salePrice != null
                              ? String(candidate.salePrice)
                              : null,
                          )}
                        </Text>
                        {candidate.sourceUrl ? (
                          <Text numberOfLines={1} style={styles.muted}>
                            {candidate.sourceUrl.replace(/^https?:\/\//, '')}
                          </Text>
                        ) : null}
                      </View>
                    </Pressable>
                  ))}
                </SectionCard>
              )}
              {assistedPhase === 'pick' ? (
                <>
                  <PrimaryButton
                    label="Volver"
                    variant="secondary"
                    onPress={backToAssistedChoice}
                  />
                  <PrimaryButton
                    label="Completar a mano"
                    variant="secondary"
                    onPress={() => setAssistedPhase('form')}
                  />
                </>
              ) : null}
              <PrimaryButton label="Cancelar" variant="secondary" onPress={leave} />
            </>
          ) : null}

          {showCopyOptions ? (
            <>
              <MobilePendingPhotoQueue
                photos={photos}
                primaryUri={primaryPhotoUri}
                required
                onAddFromLibrary={() => void addPhoto('library')}
                onAddFromCamera={() => void addPhoto('camera')}
                onRemove={removePhoto}
                onPrimaryChange={setPrimaryPhotoUri}
              />
              {assistedPhase === 'describing' ? (
                <Text accessibilityLiveRegion="polite" style={styles.muted}>
                  Redactando descripciones…
                </Text>
              ) : (
                <SectionCard title="Descripciones">
                  {copyOptions.map((option) => (
                    <Pressable
                      key={option.name}
                      accessibilityRole="button"
                      onPress={() => applyDescription(option)}
                      style={styles.candidate}
                    >
                      <View style={styles.candidateCopy}>
                        <Text style={styles.candidateName}>{option.name}</Text>
                        <Text style={styles.candidatePrice}>
                          {option.brand || 'Sin marca'}
                        </Text>
                        <Text style={styles.muted}>{option.description}</Text>
                        {option.marketingDescription ? (
                          <Text style={styles.muted}>{option.marketingDescription}</Text>
                        ) : null}
                        {Object.entries(option.extraAttributes).map(([key, value]) => (
                          <Text key={key} style={styles.muted}>
                            {fields.find((field) => field.key === key)?.label ?? key}:{' '}
                            {String(value)}
                          </Text>
                        ))}
                      </View>
                    </Pressable>
                  ))}
                </SectionCard>
              )}
              {assistedPhase === 'pick-copy' ? (
                <PrimaryButton
                  label="Volver"
                  variant="secondary"
                  onPress={backToAssistedChoice}
                />
              ) : null}
              <PrimaryButton label="Cancelar" variant="secondary" onPress={leave} />
            </>
          ) : null}

          {showForm && !showAssistedGate ? (
            <>
              <SectionCard title="Datos básicos">
                <SheetField
                  label="Nombre"
                  value={name}
                  maxLength={160}
                  onChangeText={(value) => {
                    setName(value)
                    setDirty(true)
                  }}
                  error={errors.name ?? errors.variant}
                  ref={(node: TextInput | null) => {
                    inputRefs.current.name = node
                  }}
                />
                <SheetField
                  label="Marca"
                  value={brand}
                  maxLength={80}
                  onChangeText={(value) => {
                    setBrand(value)
                    setDirty(true)
                  }}
                  error={errors.brand}
                />
                <SheetField
                  label="Descripción"
                  value={description}
                  maxLength={500}
                  multiline
                  onChangeText={(value) => {
                    setDescription(value)
                    setDirty(true)
                  }}
                  error={errors.description}
                  help="Descripción corta para inventario. Hasta 500 caracteres."
                />
                <SheetField
                  label="Descripción de marketing"
                  value={marketingDescription}
                  maxLength={2500}
                  multiline
                  onChangeText={(value) => {
                    setMarketingDescription(value)
                    setDirty(true)
                  }}
                  error={errors.marketingDescription}
                  help="Copy comercial o publicitario. Hasta 2500 caracteres."
                />

                {!isEdit ? (
                  <SheetField
                    label="Cantidad inicial"
                    help="Se registra como una entrada inicial en el historial."
                    keyboardType="number-pad"
                    value={initialQuantity}
                    onChangeText={(value) => {
                      setInitialQuantity(value)
                      setDirty(true)
                    }}
                    error={errors.initialQuantity}
                    ref={(node: TextInput | null) => {
                      inputRefs.current.initialQuantity = node
                    }}
                  />
                ) : null}

                <OptionRow
                  label="Estado de catálogo"
                  value={catalogStatus}
                  onChange={(value) => {
                    setCatalogStatus(value)
                    setDirty(true)
                  }}
                  options={['active', 'inactive'].map((status) => ({
                    value: status,
                    label: catalogStatusLabels[status],
                  }))}
                />
              </SectionCard>

              <SectionCard title="Precios de referencia">
                <Text style={styles.muted}>
                  El precio efectivo se define en cada venta y puede variar entre
                  unidades. Moneda: CLP.
                </Text>
                <SheetField
                  label="Precio de compra"
                  help="Déjalo vacío si aún no lo defines."
                  keyboardType="number-pad"
                  value={purchasePrice}
                  onChangeText={(value) => {
                    setPurchasePrice(value)
                    setDirty(true)
                  }}
                  error={errors.purchasePrice}
                  ref={(node: TextInput | null) => {
                    inputRefs.current.purchasePrice = node
                  }}
                />
                <SheetField
                  label="Precio de venta"
                  keyboardType="number-pad"
                  value={salePrice}
                  onChangeText={(value) => {
                    setSalePrice(value)
                    setDirty(true)
                  }}
                  error={errors.salePrice}
                  ref={(node: TextInput | null) => {
                    inputRefs.current.salePrice = node
                  }}
                />
              </SectionCard>

              <SectionCard title="Datos adicionales">
                {!fields.length ? (
                  <Text style={styles.muted}>
                    Todavía no defines columnas propias para este inventario.
                  </Text>
                ) : null}
                {fields.map((field) => {
                  const errorKey = `extraAttributes.${field.key}`
                  const value = attributes[field.key] ?? ''
                  const update = (next: string) => {
                    setAttributes((current) => ({ ...current, [field.key]: next }))
                    setDirty(true)
                  }
                  if (
                    field.fieldType === 'boolean' ||
                    field.fieldType === 'single_select'
                  ) {
                    const options =
                      field.fieldType === 'boolean'
                        ? [
                            { value: 'true', label: 'Sí' },
                            { value: 'false', label: 'No' },
                          ]
                        : field.options.map((option) => ({
                            value: option.key,
                            label: option.label,
                          }))
                    return (
                      <OptionRow
                        key={field.id}
                        label={`${field.label}${field.isRequired ? ' *' : ''}`}
                        value={value}
                        onChange={update}
                        options={options}
                        error={errors[errorKey]}
                      />
                    )
                  }
                  return (
                    <SheetField
                      key={field.id}
                      label={`${field.label}${field.isRequired ? ' *' : ''}`}
                      help={field.helpText || undefined}
                      keyboardType={
                        field.fieldType === 'decimal' ? 'decimal-pad' : 'default'
                      }
                      placeholder={field.fieldType === 'date' ? 'AAAA-MM-DD' : undefined}
                      value={value}
                      onChangeText={update}
                      error={errors[errorKey]}
                      ref={(node: TextInput | null) => {
                        inputRefs.current[errorKey] = node
                      }}
                    />
                  )
                })}
                <PrimaryButton
                  label="Agregar columna"
                  variant="secondary"
                  onPress={() => setColumnSheetOpen(true)}
                />
              </SectionCard>

              {!isEdit ? (
                <MobilePendingPhotoQueue
                  photos={photos}
                  primaryUri={primaryPhotoUri}
                  required={isAssisted}
                  onAddFromLibrary={() => void addPhoto('library')}
                  onAddFromCamera={() => void addPhoto('camera')}
                  onRemove={removePhoto}
                  onPrimaryChange={setPrimaryPhotoUri}
                />
              ) : (
                <SectionCard title="Fotos">
                  <Text style={styles.muted}>
                    Guarda los cambios y administra las fotos desde el detalle del
                    producto.
                  </Text>
                </SectionCard>
              )}

              <View style={styles.actions}>
                <PrimaryButton
                  label={isEdit ? 'Guardar cambios' : 'Crear producto'}
                  loading={save.isPending}
                  onPress={() => {
                    setApiError(null)
                    if (!validate()) return
                    save.mutate()
                  }}
                />
                <PrimaryButton label="Cancelar" variant="secondary" onPress={leave} />
              </View>
            </>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>

      <CustomFieldSheet
        visible={columnSheetOpen}
        activeCount={activeCount}
        maxActiveFields={maxActiveFields}
        onClose={() => setColumnSheetOpen(false)}
        onCreated={(field) => {
          // The draft survives: only the new key is seeded, by key, not position.
          setAttributes((current) => ({ ...current, [field.key]: '' }))
        }}
      />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  safeArea: { backgroundColor: colors.paper, flex: 1 },
  content: { gap: 18, padding: 20, paddingBottom: 48 },
  heading: { gap: 6 },
  eyebrow: {
    color: colors.green,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.4,
    textTransform: 'uppercase',
  },
  title: { color: colors.ink, fontSize: 28, fontWeight: '800', letterSpacing: -1 },
  muted: { color: colors.inkSoft, fontSize: 14, lineHeight: 20 },
  loading: { color: colors.inkSoft, padding: 24 },
  notFound: { gap: 14, padding: 24 },
  summary: {
    backgroundColor: colors.errorPale,
    borderColor: '#edc6bc',
    borderRadius: 14,
    borderWidth: 1,
    gap: 6,
    padding: 16,
  },
  summaryTitle: { color: colors.error, fontSize: 15, fontWeight: '800' },
  summaryItem: { color: colors.error, fontSize: 14, lineHeight: 20 },
  actions: { gap: 12 },
  choiceActions: { alignSelf: 'stretch', gap: 12, width: '100%' },
  sourceRow: {
    borderColor: colors.line,
    borderRadius: 12,
    borderWidth: 1,
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  sourceName: { color: colors.ink, fontSize: 16, fontWeight: '700' },
  candidate: {
    borderColor: colors.line,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 12,
    minHeight: 72,
    overflow: 'hidden',
    padding: 10,
  },
  candidateImage: { borderRadius: 8, height: 64, width: 64 },
  candidateMissing: {
    alignItems: 'center',
    backgroundColor: '#f3f1ea',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  candidateCopy: { flex: 1, gap: 4, justifyContent: 'center' },
  candidateName: { color: colors.ink, fontSize: 16, fontWeight: '700' },
  candidatePrice: { color: colors.green, fontSize: 15, fontWeight: '700' },
})
