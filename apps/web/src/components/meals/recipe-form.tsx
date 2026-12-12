'use client'

import { useState, useTransition, useRef, useCallback } from 'react'
import { toast } from 'sonner'
import { Plus, X, Loader2, Sparkles, ClipboardPaste, Camera, Upload, ImageIcon, ShieldCheck, Link2, ExternalLink, TriangleAlert } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { createRecipe, updateRecipe, parseRecipeText, extractRecipeFromPhoto, uploadRecipeImage } from '@/app/(dashboard)/meals/actions'
import { importRecipeFromLink } from '@/app/(dashboard)/meals/link-import-actions'
import { sourceUrlHost } from '@/lib/recipe-source-url'
import type { Recipe, RecipeIngredient, GeneratedRecipe } from '@/types/database'
import { decideScanFallback } from '@/lib/ocr/scan-fallback'
import { useOcrScan } from './use-ocr-scan'
import { RecipeOcrReview } from './recipe-ocr-review'

const UNITS = [
  '', 'cups', 'tbsp', 'tsp', 'oz', 'lbs', 'pieces', 'whole',
  'cloves', 'cans', 'ml', 'liters', 'grams', 'kg', 'slices', 'pinch',
]

const ACCEPTED_IMAGE_TYPES = 'image/jpeg,image/png,image/webp'
/** The on-device OCR path decodes in the browser, so it takes any image the browser can open (HEIC on Safari). */
const OCR_IMAGE_TYPES = 'image/*'

interface RecipeFormProps {
  recipe?: Recipe
  initialData?: GeneratedRecipe
  householdId: string
  onSaved: () => void
  onCancel: () => void
}

function fileToBase64(file: File): Promise<{ base64: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = reader.result as string
      // Strip data URL prefix: "data:image/jpeg;base64,..."
      const base64 = result.split(',')[1]
      resolve({ base64, mimeType: file.type })
    }
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

export function RecipeForm({
  recipe,
  initialData,
  householdId,
  onSaved,
  onCancel,
}: RecipeFormProps) {
  // initialData (from AI generator) pre-fills the form in "create" mode
  const seed = recipe ?? initialData
  const [title, setTitle] = useState(seed?.title ?? '')
  const [description, setDescription] = useState(seed?.description ?? '')
  const [ingredients, setIngredients] = useState<RecipeIngredient[]>(() => {
    const src = recipe ? recipe.ingredients : initialData?.ingredients
    if (src && Array.isArray(src) && src.length > 0) {
      return src as unknown as RecipeIngredient[]
    }
    return [{ item: '', quantity: '', unit: '' }]
  })
  const [instructions, setInstructions] = useState<string[]>(() => {
    const src = recipe ? recipe.instructions : initialData?.instructions
    if (src && Array.isArray(src) && src.length > 0) {
      return src as string[]
    }
    return ['']
  })
  const [tagsInput, setTagsInput] = useState(
    recipe?.tags?.join(', ') ?? initialData?.tags?.join(', ') ?? ''
  )
  const [isPending, startTransition] = useTransition()

  // Paste recipe state
  const [mode, setMode] = useState<'scan' | 'paste' | 'link' | 'manual'>(
    recipe || initialData ? 'manual' : 'scan'
  )
  const [pasteText, setPasteText] = useState('')
  const [isParsing, startParsing] = useTransition()
  const [parsedByAI, setParsedByAI] = useState(!!initialData)
  const [pasteError, setPasteError] = useState<string | null>(null)
  // `source` is what gets stored; the recipes.source check constraint allows only
  // 'manual', 'ai_generated' and 'imported'. `scanKind` only drives the badge.
  const [source, setSource] = useState<string>(initialData ? 'ai_generated' : 'manual')
  const [scanKind, setScanKind] = useState<'ai' | null>(null)

  // Link import state. `sourceUrl` is the page the recipe was read from; it is
  // saved with the recipe and shown on the recipe page.
  const [linkUrl, setLinkUrl] = useState('')
  const [isFetchingLink, startFetchingLink] = useTransition()
  const [linkError, setLinkError] = useState<{ message: string; destination?: string; photoLabel?: string } | null>(null)
  const [sourceUrl, setSourceUrl] = useState<string | null>(null)
  const [importNotes, setImportNotes] = useState<string[]>([])

  // Photo scan state
  const [isScanning, startScanning] = useTransition()
  const [scanMethod, setScanMethod] = useState<'ai' | 'ocr'>('ai')
  const ocr = useOcrScan()
  // Whether the OCR run started as the AI fallback (the photo was then already sent to the server).
  const [ocrAfterAi, setOcrAfterAi] = useState(false)
  const methodRefs = useRef<Record<'ai' | 'ocr', HTMLButtonElement | null>>({ ai: null, ocr: null })
  const ocrRunning = ocr.state.kind === 'running'
  const scanInputRef = useRef<HTMLInputElement>(null)

  // Thumbnail state
  const [thumbnailPreview, setThumbnailPreview] = useState<string | null>(
    recipe?.image_url ?? null
  )
  const [thumbnailFile, setThumbnailFile] = useState<File | null>(null)
  const thumbnailInputRef = useRef<HTMLInputElement>(null)

  function addIngredient() {
    setIngredients((prev) => [...prev, { item: '', quantity: '', unit: '' }])
  }

  function removeIngredient(index: number) {
    setIngredients((prev) => prev.filter((_, i) => i !== index))
  }

  function updateIngredient(index: number, field: keyof RecipeIngredient, value: string) {
    setIngredients((prev) =>
      prev.map((ing, i) => (i === index ? { ...ing, [field]: value } : ing))
    )
  }

  function addInstruction() {
    setInstructions((prev) => [...prev, ''])
  }

  function removeInstruction(index: number) {
    setInstructions((prev) => prev.filter((_, i) => i !== index))
  }

  function updateInstruction(index: number, value: string) {
    setInstructions((prev) => prev.map((s, i) => (i === index ? value : s)))
  }

  // Handle photo scan: AI extraction when chosen (falling back to on-device OCR if the AI
  // is unavailable), or on-device OCR directly. Neither saves anything.
  const handleScanFile = useCallback(async (file: File) => {
    setPasteError(null)

    if (scanMethod === 'ocr') {
      if (!file.type.startsWith('image/')) {
        toast.error('Please select an image')
        return
      }
      setOcrAfterAi(false)
      void ocr.start(file)
      return
    }

    if (!file.type.match(/^image\/(jpeg|png|webp)$/)) {
      toast.error('Please select a JPEG, PNG, or WebP image')
      return
    }

    startScanning(async () => {
      let error: string | undefined
      let thrown = false
      try {
        const { base64, mimeType } = await fileToBase64(file)
        const result = await extractRecipeFromPhoto(base64, mimeType, householdId)

        if (result.recipe && !result.error) {
          setTitle(result.recipe.title)
          setDescription(result.recipe.description ?? '')
          setIngredients(
            result.recipe.ingredients.length > 0
              ? (result.recipe.ingredients as unknown as RecipeIngredient[])
              : [{ item: '', quantity: '', unit: '' }]
          )
          setInstructions(
            result.recipe.instructions.length > 0
              ? result.recipe.instructions
              : ['']
          )
          setTagsInput(result.recipe.tags.join(', '))
          setParsedByAI(true)
          setSourceUrl(null)
          setImportNotes([])
          setScanKind('ai')
          setSource('imported')
          setMode('manual')
          toast.success('Recipe scanned successfully — review and save')
          return
        }
        error = result.error ?? 'The AI scan returned nothing.'
      } catch {
        thrown = true
      }

      const decision = decideScanFallback({ error, thrown })
      if (decision.fallback) {
        // The AI path failed or is unavailable: read the photo on this device instead.
        toast.info(decision.message)
        setOcrAfterAi(true)
        void ocr.start(file)
      } else {
        toast.error(decision.message || 'Failed to scan recipe from photo')
      }
    })
  }, [householdId, scanMethod, ocr])

  // Handle thumbnail selection
  function handleThumbnailSelect(file: File) {
    if (!file.type.match(/^image\/(jpeg|png|webp)$/)) {
      toast.error('Please select a JPEG, PNG, or WebP image')
      return
    }

    setThumbnailFile(file)
    // Show preview
    const reader = new FileReader()
    reader.onload = () => setThumbnailPreview(reader.result as string)
    reader.readAsDataURL(file)
  }

  function handleParse() {
    if (!pasteText.trim()) {
      toast.error('Please paste some recipe text first')
      return
    }

    setPasteError(null)
    startParsing(async () => {
      const fd = new FormData()
      fd.set('householdId', householdId)
      fd.set('text', pasteText.trim())

      const result = await parseRecipeText(fd)
      if (result.error) {
        if (result.error.includes('limit')) {
          setPasteError(result.error)
        } else {
          toast.error(result.error)
        }
        return
      }

      if (result.recipe) {
        // Pre-fill form fields with parsed data
        setTitle(result.recipe.title)
        setDescription(result.recipe.description ?? '')
        setIngredients(
          result.recipe.ingredients.length > 0
            ? (result.recipe.ingredients as unknown as RecipeIngredient[])
            : [{ item: '', quantity: '', unit: '' }]
        )
        setInstructions(
          result.recipe.instructions.length > 0
            ? result.recipe.instructions
            : ['']
        )
        setTagsInput(result.recipe.tags.join(', '))
        setParsedByAI(true)
        setSource('ai_generated')
        // Not from a link: drop any source link from an earlier link import.
        setSourceUrl(null)
        setImportNotes([])
        setMode('manual')
        toast.success('Recipe parsed successfully — review and save')
      }
    })
  }

  function handleImportLink() {
    if (!linkUrl.trim()) {
      toast.error('Paste a link to a recipe page first')
      return
    }

    setLinkError(null)
    startFetchingLink(async () => {
      const fd = new FormData()
      fd.set('householdId', householdId)
      fd.set('url', linkUrl.trim())

      let result: Awaited<ReturnType<typeof importRecipeFromLink>>
      try {
        result = await importRecipeFromLink(fd)
      } catch {
        setLinkError({ message: 'The link could not be imported. Try again.' })
        return
      }
      if (!result.ok) {
        setLinkError({
          message: result.message,
          destination: result.destination,
          photoLabel: result.error === 'pinterest' ? result.alternativeLabel : undefined,
        })
        return
      }

      const r = result.recipe
      setTitle(r.title)
      setDescription(r.description)
      setIngredients(r.ingredients.length > 0 ? r.ingredients : [{ item: '', quantity: '', unit: '' }])
      setInstructions(r.instructions.length > 0 ? r.instructions : [''])
      setTagsInput(r.tags.join(', '))
      setSourceUrl(r.sourceUrl)
      setImportNotes([result.notice, ...result.warnings].filter((n): n is string => !!n))
      setParsedByAI(false)
      setScanKind(null)
      setSource('imported')
      setMode('manual')
      toast.success('Recipe read from the page. Review it and save.')
    })
  }

  function handleSubmit() {
    if (!title.trim()) {
      toast.error('Title is required')
      return
    }

    const validIngredients = ingredients.filter((ing) => ing.item.trim())
    if (validIngredients.length === 0) {
      toast.error('At least one ingredient is required')
      return
    }

    const validInstructions = instructions.filter((s) => s.trim())

    startTransition(async () => {
      const fd = new FormData()
      fd.set('householdId', householdId)
      fd.set('title', title.trim())
      fd.set('description', description.trim())
      fd.set('ingredients', JSON.stringify(validIngredients))
      fd.set('instructions', JSON.stringify(validInstructions))
      fd.set('tags', tagsInput)
      fd.set('source', source)
      if (!recipe && sourceUrl) fd.set('source_url', sourceUrl)

      if (recipe) {
        fd.set('recipeId', recipe.id)
        const result = await updateRecipe(fd)
        if (result.error) {
          toast.error(result.error)
          return
        }

        // Upload thumbnail if a new file was selected
        if (thumbnailFile) {
          const { base64, mimeType } = await fileToBase64(thumbnailFile)
          const uploadResult = await uploadRecipeImage(householdId, recipe.id, base64, mimeType)
          if (uploadResult.error) {
            toast.error(`Recipe saved but image upload failed: ${uploadResult.error}`)
          }
        }

        toast.success('Recipe updated')
        onSaved()
      } else {
        const result = await createRecipe(fd)
        if (result.error) {
          toast.error(result.error)
          return
        }

        // Upload thumbnail if a file was selected and we got a recipe ID back
        if (thumbnailFile && result.recipe) {
          const { base64, mimeType } = await fileToBase64(thumbnailFile)
          const uploadResult = await uploadRecipeImage(householdId, result.recipe.id, base64, mimeType)
          if (uploadResult.error) {
            toast.error(`Recipe created but image upload failed: ${uploadResult.error}`)
          }
        }

        toast.success('Recipe created')
        onSaved()
      }
    })
  }

  // While a scan is in flight the mode tabs are locked, so the manual form and the
  // review screen can never show together.
  const busyScanning = isScanning || ocrRunning
  // The tabs are also locked while a link import or a Paste Text parse is in
  // flight, so a late answer can never overwrite fields the user moved on from.
  const tabsLocked = busyScanning || isFetchingLink || isParsing

  // Drag-and-drop handlers for scan mode
  const [isDragOver, setIsDragOver] = useState(false)

  function handleDragOver(e: React.DragEvent) {
    e.preventDefault()
    setIsDragOver(true)
  }

  function handleDragLeave(e: React.DragEvent) {
    e.preventDefault()
    setIsDragOver(false)
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault()
    setIsDragOver(false)
    // One photo at a time: ignore a drop while a scan is running.
    if (busyScanning) return
    const file = e.dataTransfer.files[0]
    if (file) handleScanFile(file)
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onCancel() }}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {recipe ? 'Edit Recipe' : 'New Recipe'}
            {parsedByAI && (
              <Badge variant="secondary" className="text-xs gap-1">
                <Sparkles className="size-3" />
                {scanKind === 'ai' ? 'Scanned by AI' : 'Parsed by AI'}
              </Badge>
            )}
          </DialogTitle>
        </DialogHeader>

        {/* Review of a recipe read from a photo on this device (nothing saved yet) */}
        {ocr.state.kind === 'done' && !recipe && (
          <RecipeOcrReview
            key={ocr.state.text}
            text={ocr.state.text}
            householdId={householdId}
            photoSentToServer={ocrAfterAi}
            onSaved={() => {
              ocr.reset()
              onSaved()
            }}
            onCancel={() => ocr.reset()}
          />
        )}

        {/* Tabs — only show when creating (not editing) */}
        {!recipe && ocr.state.kind !== 'done' && (
          <div className="flex rounded-lg border border-input overflow-hidden">
            <button
              type="button"
              onClick={() => setMode('scan')}
              disabled={tabsLocked}
              className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-sm font-medium transition-colors disabled:opacity-50 ${
                mode === 'scan'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-transparent text-muted-foreground hover:bg-muted'
              }`}
            >
              <Camera className="size-4" />
              Scan Photo
            </button>
            <button
              type="button"
              onClick={() => setMode('paste')}
              disabled={tabsLocked}
              className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-sm font-medium transition-colors disabled:opacity-50 ${
                mode === 'paste'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-transparent text-muted-foreground hover:bg-muted'
              }`}
            >
              <ClipboardPaste className="size-4" />
              Paste Text
            </button>
            <button
              type="button"
              onClick={() => setMode('link')}
              disabled={tabsLocked}
              className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-sm font-medium transition-colors disabled:opacity-50 ${
                mode === 'link'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-transparent text-muted-foreground hover:bg-muted'
              }`}
            >
              <Link2 className="size-4" />
              Paste a Link
            </button>
            <button
              type="button"
              onClick={() => setMode('manual')}
              disabled={tabsLocked}
              className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-sm font-medium transition-colors disabled:opacity-50 ${
                mode === 'manual'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-transparent text-muted-foreground hover:bg-muted'
              }`}
            >
              <Plus className="size-4" />
              Manual
            </button>
          </div>
        )}

        {/* Scan mode — photo upload */}
        {mode === 'scan' && !recipe && ocr.state.kind !== 'done' && (
          <div className="space-y-4">
            <div
              role="radiogroup"
              aria-label="Scan method"
              className="grid grid-cols-2 gap-2"
              onKeyDown={(e) => {
                if (busyScanning) return
                const order = ['ai', 'ocr'] as const
                const i = order.indexOf(scanMethod)
                let next: number | null = null
                if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (i + 1) % order.length
                else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (i - 1 + order.length) % order.length
                else if (e.key === 'Home') next = 0
                else if (e.key === 'End') next = order.length - 1
                if (next === null) return
                e.preventDefault()
                setScanMethod(order[next])
                methodRefs.current[order[next]]?.focus()
              }}
            >
              {(
                [
                  ['ai', 'Scan with AI', 'Sends the photo to the AI service'],
                  ['ocr', 'Photo (no AI)', 'Reads the text on this device'],
                ] as const
              ).map(([value, title, hint]) => (
                <button
                  key={value}
                  ref={(el) => {
                    methodRefs.current[value] = el
                  }}
                  type="button"
                  role="radio"
                  aria-checked={scanMethod === value}
                  tabIndex={scanMethod === value ? 0 : -1}
                  disabled={busyScanning}
                  onClick={() => setScanMethod(value)}
                  className={`rounded-lg border p-2 text-left transition-colors disabled:opacity-50 ${
                    scanMethod === value ? 'border-primary bg-primary/5' : 'border-input hover:bg-muted'
                  }`}
                >
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    {value === 'ocr' ? <ShieldCheck className="size-4" /> : <Sparkles className="size-4" />}
                    {title}
                  </span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">{hint}</span>
                </button>
              ))}
            </div>

            {ocr.state.kind === 'error' && !ocr.state.cancelled && (
              <div role="alert" className="rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
                {ocr.state.message}
              </div>
            )}

            {pasteError && (
              <div className="rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
                {pasteError}
              </div>
            )}

            {ocr.state.kind === 'running' && (
              <div className="space-y-3 rounded-xl border p-6" aria-live="polite">
                <div className="flex items-center gap-2">
                  <Loader2 className="size-5 animate-spin text-primary" />
                  <p className="text-sm font-medium">{ocr.state.progress.label}...</p>
                </div>
                <div
                  role="progressbar"
                  aria-label="Reading the photo"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(ocr.state.progress.overall * 100)}
                  className="h-2 w-full overflow-hidden rounded-full bg-muted"
                >
                  <div
                    className="h-full rounded-full bg-primary transition-[width]"
                    style={{ width: `${Math.round(ocr.state.progress.overall * 100)}%` }}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  {ocrAfterAi
                    ? 'The AI scan ran first, so the photo was already sent to the server and the AI provider. It is now being read again on this device.'
                    : 'Reading happens on this device; the photo is not uploaded.'}{' '}
                  The first time downloads about 7 MB of reading data from this site, then it is kept for next time.
                </p>
                <Button type="button" variant="outline" onClick={ocr.cancel} className="min-h-[44px]">
                  Cancel
                </Button>
              </div>
            )}

            <div
              hidden={ocr.state.kind === 'running'}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              onClick={() => !isScanning && scanInputRef.current?.click()}
              className={`flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed p-8 cursor-pointer transition-colors ${
                isDragOver
                  ? 'border-primary bg-primary/5'
                  : 'border-muted-foreground/25 hover:border-primary/50 hover:bg-muted/50'
              }`}
            >
              {isScanning ? (
                <>
                  <Loader2 className="size-8 animate-spin text-primary" />
                  <div className="text-center">
                    <p className="text-sm font-medium">Scanning recipe...</p>
                    <p className="text-xs text-muted-foreground mt-1">AI is reading your recipe photo</p>
                    <p className="text-xs text-muted-foreground">The photo is sent to the AI service. If that fails, it is read on this device instead.</p>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <Camera className="size-6" />
                    <Upload className="size-6" />
                  </div>
                  <div className="text-center">
                    <p className="text-sm font-medium">Scan a recipe card or photo</p>
                    <p className="text-xs text-muted-foreground mt-1">
                      Drop an image here or tap to upload
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {scanMethod === 'ocr' ? 'Any photo: JPEG, PNG, WebP or HEIC' : 'JPEG, PNG, or WebP'}
                    </p>
                  </div>
                </>
              )}
              <input
                ref={scanInputRef}
                type="file"
                accept={scanMethod === 'ocr' ? OCR_IMAGE_TYPES : ACCEPTED_IMAGE_TYPES}
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) handleScanFile(file)
                  // Reset so the same file can be re-selected
                  e.target.value = ''
                }}
              />
            </div>
          </div>
        )}

        {/* Paste mode */}
        {mode === 'paste' && !recipe && ocr.state.kind !== 'done' && (
          <div className="space-y-4">
            {pasteError && (
              <div className="rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
                {pasteError}
              </div>
            )}

            <div>
              <Label htmlFor="paste-text">Paste recipe text</Label>
              <textarea
                id="paste-text"
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder="Paste recipe text from a blog, website, or any source..."
                className="flex min-h-[200px] w-full rounded-lg border border-input bg-transparent px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring mt-1"
                rows={8}
              />
            </div>

            <Button
              onClick={handleParse}
              disabled={isParsing || !pasteText.trim()}
              className="w-full min-h-[48px] gap-2"
            >
              {isParsing ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  Sidekick is reading your recipe...
                </>
              ) : (
                <>
                  <Sparkles className="size-4" />
                  Parse with AI
                </>
              )}
            </Button>
          </div>
        )}

        {/* Link mode: the server downloads the page the user chose and reads the recipe */}
        {mode === 'link' && !recipe && ocr.state.kind !== 'done' && (
          <div className="space-y-4">
            {linkError && (
              <div role="alert" className="space-y-2 rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
                <p>{linkError.message}</p>
                {linkError.destination && (
                  <p>
                    This link led to <span className="font-medium">{linkError.destination}</span>.
                  </p>
                )}
                {linkError.photoLabel && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setLinkError(null)
                      setMode('scan')
                    }}
                    className="gap-1"
                  >
                    <Camera className="size-3" />
                    {linkError.photoLabel}
                  </Button>
                )}
              </div>
            )}

            <div>
              <Label htmlFor="recipe-link">Link to a recipe page</Label>
              <Input
                id="recipe-link"
                type="url"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                value={linkUrl}
                onChange={(e) => setLinkUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !isFetchingLink) {
                    e.preventDefault()
                    handleImportLink()
                  }
                }}
                placeholder="www.example.com/banana-bread"
                className="mt-1"
              />
              <p className="mt-1 text-xs text-muted-foreground">
                Our server opens this page to read the recipe. Only the page address is sent to the site, with no
                cookies or account details. Nothing is saved until you review the recipe and press Create Recipe.
              </p>
            </div>

            <Button
              onClick={handleImportLink}
              disabled={isFetchingLink || !linkUrl.trim()}
              className="w-full min-h-[48px] gap-2"
            >
              {isFetchingLink ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  Reading the page...
                </>
              ) : (
                <>
                  <Link2 className="size-4" />
                  Import from Link
                </>
              )}
            </Button>
          </div>
        )}

        {/* Manual mode (existing form) */}
        {(mode === 'manual' || recipe) && ocr.state.kind !== 'done' && !ocrRunning && (
          <>
            <div className="space-y-4">
              {!recipe && sourceUrl && (
                <p className="text-sm">
                  <span className="text-muted-foreground">Imported from </span>
                  <a
                    href={sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    referrerPolicy="no-referrer"
                    className="inline-flex items-center gap-1 font-medium text-primary underline-offset-4 hover:underline break-all"
                  >
                    {sourceUrlHost(sourceUrl) ?? 'the page'}
                    <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
                    <span className="sr-only">(opens in a new tab)</span>
                  </a>
                </p>
              )}

              {!recipe && importNotes.length > 0 && (
                <div
                  role="status"
                  className="flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200"
                >
                  <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <ul className="space-y-1">
                    {importNotes.map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Title */}
              <div>
                <Label htmlFor="recipe-title">Title *</Label>
                <Input
                  id="recipe-title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Recipe title"
                />
              </div>

              {/* Description */}
              <div>
                <Label htmlFor="recipe-desc">Description</Label>
                <textarea
                  id="recipe-desc"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Brief description..."
                  className="flex min-h-[60px] w-full rounded-lg border border-input bg-transparent px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  rows={2}
                />
              </div>

              {/* Recipe Image / Thumbnail */}
              <div>
                <Label>Recipe Image</Label>
                <div className="mt-1 flex items-center gap-3">
                  {thumbnailPreview ? (
                    <div className="relative">
                      <img
                        src={thumbnailPreview}
                        alt="Recipe thumbnail"
                        className="size-20 rounded-lg object-cover border"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          setThumbnailPreview(null)
                          setThumbnailFile(null)
                        }}
                        className="absolute -top-1.5 -right-1.5 size-5 rounded-full bg-destructive text-destructive-foreground flex items-center justify-center"
                      >
                        <X className="size-3" />
                      </button>
                    </div>
                  ) : (
                    <div
                      onClick={() => thumbnailInputRef.current?.click()}
                      className="size-20 rounded-lg border-2 border-dashed border-muted-foreground/25 flex items-center justify-center cursor-pointer hover:border-primary/50 hover:bg-muted/50 transition-colors"
                    >
                      <ImageIcon className="size-6 text-muted-foreground" />
                    </div>
                  )}
                  <div className="flex-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => thumbnailInputRef.current?.click()}
                      className="gap-1"
                    >
                      <Upload className="size-3" />
                      {thumbnailPreview ? 'Change Image' : 'Upload Image'}
                    </Button>
                    <p className="text-xs text-muted-foreground mt-1">JPEG, PNG, or WebP</p>
                  </div>
                  <input
                    ref={thumbnailInputRef}
                    type="file"
                    accept={ACCEPTED_IMAGE_TYPES}
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0]
                      if (file) handleThumbnailSelect(file)
                      e.target.value = ''
                    }}
                  />
                </div>
              </div>

              {/* Ingredients */}
              <div>
                <Label>Ingredients *</Label>
                <div className="space-y-2 mt-1">
                  {ingredients.map((ing, i) => (
                    <div key={i} className="flex items-center gap-1.5">
                      <Input
                        placeholder="Item"
                        value={ing.item}
                        onChange={(e) => updateIngredient(i, 'item', e.target.value)}
                        className="flex-1"
                      />
                      <Input
                        placeholder="Qty"
                        value={ing.quantity}
                        onChange={(e) => updateIngredient(i, 'quantity', e.target.value)}
                        className="w-16"
                      />
                      <select
                        value={ing.unit}
                        onChange={(e) => updateIngredient(i, 'unit', e.target.value)}
                        className="h-8 rounded-lg border border-input bg-transparent px-2 text-sm"
                      >
                        {UNITS.map((u) => (
                          <option key={u} value={u}>
                            {u || 'unit'}
                          </option>
                        ))}
                      </select>
                      <button
                        onClick={() => removeIngredient(i)}
                        className="size-8 flex items-center justify-center rounded-lg text-muted-foreground hover:text-destructive hover:bg-muted transition-colors shrink-0"
                      >
                        <X className="size-4" />
                      </button>
                    </div>
                  ))}
                  <Button variant="outline" size="sm" onClick={addIngredient} className="gap-1">
                    <Plus className="size-3" />
                    Add Ingredient
                  </Button>
                </div>
              </div>

              {/* Instructions */}
              <div>
                <Label>Instructions</Label>
                <div className="space-y-2 mt-1">
                  {instructions.map((step, i) => (
                    <div key={i} className="flex items-center gap-1.5">
                      <span className="text-xs text-muted-foreground w-5 text-right shrink-0">
                        {i + 1}.
                      </span>
                      <Input
                        placeholder={`Step ${i + 1}`}
                        value={step}
                        onChange={(e) => updateInstruction(i, e.target.value)}
                        className="flex-1"
                      />
                      <button
                        onClick={() => removeInstruction(i)}
                        className="size-8 flex items-center justify-center rounded-lg text-muted-foreground hover:text-destructive hover:bg-muted transition-colors shrink-0"
                      >
                        <X className="size-4" />
                      </button>
                    </div>
                  ))}
                  <Button variant="outline" size="sm" onClick={addInstruction} className="gap-1">
                    <Plus className="size-3" />
                    Add Step
                  </Button>
                </div>
              </div>

              {/* Tags */}
              <div>
                <Label htmlFor="recipe-tags">Tags (comma-separated)</Label>
                <Input
                  id="recipe-tags"
                  value={tagsInput}
                  onChange={(e) => setTagsInput(e.target.value)}
                  placeholder="e.g. quick, vegetarian, kid-friendly"
                />
              </div>
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={onCancel} className="min-h-[44px]">
                Cancel
              </Button>
              <Button onClick={handleSubmit} disabled={isPending} className="min-h-[44px]">
                {isPending ? (
                  <>
                    <Loader2 className="size-4 animate-spin mr-1" />
                    Saving...
                  </>
                ) : (
                  recipe ? 'Update Recipe' : 'Create Recipe'
                )}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
