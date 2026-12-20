'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { VOCAL_ROLES, type VocalRole, type RehearsalChorister, type ServiceProgramItemWithProfile } from '@/lib/database.types'
import { buildWhatsAppLinks, type WhatsAppLink } from '@/lib/whatsapp'
import { haitiInputToISO, isoToHaitiInput } from '@/lib/rehearsal-time'
import { DEFAULT_PROGRAM_ITEMS, mergeServiceRecipients } from '@/lib/service-program'
import ServiceProgramEditor, { type ProgramItemDraft } from '@/components/ServiceProgramEditor'

interface Song { id: string; title: string }
interface ChoristerProfile { id: string; full_name: string; email?: string | null; phone?: string | null }

interface Rehearsal {
  id: string
  starts_at: string
  location: string | null
  notes: string | null
  title?: string | null
  notify_selected?: boolean
  public_token?: string | null
  public_access_enabled?: boolean
  rehearsal_songs?: { songs: Song; order_index: number }[]
}

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? 'https://choeur-meesl.vercel.app'

interface Props {
  songs: Song[]
  choristers: ChoristerProfile[]
  rehearsal?: Rehearsal
  initialChoristers?: RehearsalChorister[]
  initialProgramItems?: ServiceProgramItemWithProfile[]
  editMode?: boolean
}

type ChoristerSelection = { profile_id: string; vocal_role: VocalRole }

// Bloc repliable réutilisé pour chaque section du formulaire — préserve les valeurs
// saisies (les champs ne sont jamais démontés, juste masqués par le navigateur).
function FormSection({
  title, subtitle, defaultOpen = true, children,
}: { title: string; subtitle?: string; defaultOpen?: boolean; children: React.ReactNode }) {
  return (
    <details className="group border border-[#E2B36A]/50 rounded-xl overflow-hidden" open={defaultOpen}>
      <summary className="bg-[#5A3318] px-4 py-2.5 cursor-pointer select-none list-none flex items-center justify-between gap-2 [&::-webkit-details-marker]:hidden">
        <div>
          <h4 className="font-cinzel text-white text-sm tracking-wide">{title}</h4>
          {subtitle && <p className="text-[#E2B36A]/80 text-xs mt-0.5">{subtitle}</p>}
        </div>
        <svg className="w-4 h-4 text-[#E2B36A] flex-shrink-0 transition-transform group-open:rotate-180" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </summary>
      <div className="p-3 bg-[#FBF6EC]/40">{children}</div>
    </details>
  )
}

export default function RehearsalManager({ songs, choristers, rehearsal, initialChoristers, initialProgramItems, editMode }: Props) {
  const router = useRouter()
  const supabase = createClient()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  // Form fields
  const [form, setForm] = useState({
    title: rehearsal?.title ?? '',
    starts_at: rehearsal?.starts_at ? isoToHaitiInput(rehearsal.starts_at) : '',
    location: rehearsal?.location ?? '',
    notes: rehearsal?.notes ?? '',
    notify_email: rehearsal?.notify_selected ?? false,
    notify_whatsapp: false,
    public_access_enabled: rehearsal?.public_access_enabled ?? false,
  })

  // Lien public de la programmation (invités externes) — connu après le premier enregistrement
  const [publicToken, setPublicToken] = useState<string | null>(rehearsal?.public_token ?? null)
  const [copyFeedback, setCopyFeedback] = useState('')

  const [selectedSongs, setSelectedSongs] = useState<string[]>(
    rehearsal?.rehearsal_songs?.map(rs => rs.songs.id) ?? []
  )

  const [selectedChoristers, setSelectedChoristers] = useState<ChoristerSelection[]>(
    initialChoristers?.map(rc => ({ profile_id: rc.profile_id, vocal_role: rc.vocal_role as VocalRole })) ?? []
  )

  // Programmation du culte — préchargée avec les 14 éléments par défaut si aucune n'existe encore
  const [programItems, setProgramItems] = useState<ProgramItemDraft[]>(
    initialProgramItems && initialProgramItems.length > 0
      ? [...initialProgramItems]
          .sort((a, b) => a.order_index - b.order_index)
          .map(it => ({
            key: it.id,
            item_type: it.item_type,
            label: it.label,
            assignee_mode: it.profile_id ? 'member' : (it.external_name ? 'external' : 'none'),
            profile_id: it.profile_id,
            external_name: it.external_name ?? '',
            external_email: it.external_email ?? '',
            external_phone: it.external_phone ?? '',
            note: it.note ?? '',
          }))
      : DEFAULT_PROGRAM_ITEMS.map((it, i) => ({
          key: `default-${i}`,
          item_type: it.item_type,
          label: it.label,
          assignee_mode: 'none',
          profile_id: null,
          external_name: '',
          external_email: '',
          external_phone: '',
          note: '',
        }))
  )

  // WhatsApp panel — shown after save when notify_whatsapp was checked
  const [whatsappLinks, setWhatsappLinks] = useState<WhatsAppLink[] | null>(null)

  // Verrouille le défilement de la page derrière l'overlay pendant qu'il est ouvert
  useEffect(() => {
    if (!open) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prevOverflow }
  }, [open])

  // Ferme l'overlay avec Échap
  useEffect(() => {
    if (!open) return
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [open])

  function setField(k: string, v: string | boolean) { setForm(f => ({ ...f, [k]: v })) }

  function toggleChorister(id: string) {
    setSelectedChoristers(prev => {
      if (prev.find(c => c.profile_id === id)) return prev.filter(c => c.profile_id !== id)
      return [...prev, { profile_id: id, vocal_role: 'Autre' }]
    })
  }

  function setChoristerRole(id: string, role: VocalRole) {
    setSelectedChoristers(prev => prev.map(c => c.profile_id === id ? { ...c, vocal_role: role } : c))
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError('')

    const missingExternalName = programItems.find(it => it.assignee_mode === 'external' && !it.external_name.trim())
    if (missingExternalName) {
      setError(`Veuillez saisir le nom de l'invité pour « ${missingExternalName.label || 'un élément de la programmation'} ».`)
      return
    }

    setLoading(true)
    setWhatsappLinks(null)

    const payload = {
      title: form.title || null,
      starts_at: haitiInputToISO(form.starts_at),
      location: form.location || null,
      notes: form.notes || null,
      notify_selected: form.notify_email,
      public_access_enabled: form.public_access_enabled,
    }

    let rehearsalId = rehearsal?.id
    // Le token existe déjà (colonne à défaut DB) dès qu'un culte a été enregistré une première fois
    let currentPublicToken = publicToken

    if (rehearsal) {
      const { error: err } = await supabase.from('rehearsals').update(payload).eq('id', rehearsal.id)
      if (err) { setError(err.message); setLoading(false); return }
    } else {
      const { data, error: err } = await supabase.from('rehearsals').insert(payload).select().single()
      if (err) { setError(err.message); setLoading(false); return }
      rehearsalId = data.id
      currentPublicToken = data.public_token
      setPublicToken(data.public_token)
    }

    if (rehearsalId) {
      // Songs
      await supabase.from('rehearsal_songs').delete().eq('rehearsal_id', rehearsalId)
      if (selectedSongs.length > 0) {
        const { error: songsErr } = await supabase.from('rehearsal_songs').insert(
          selectedSongs.map((sid, i) => ({ rehearsal_id: rehearsalId!, song_id: sid, order_index: i }))
        )
        if (songsErr) {
          setError(`Erreur chants : ${songsErr.message} (code: ${songsErr.code})`)
          setLoading(false)
          return
        }
      }

      // Choristers
      await supabase.from('rehearsal_choristers').delete().eq('rehearsal_id', rehearsalId)
      if (selectedChoristers.length > 0) {
        const { error: choristersErr } = await supabase.from('rehearsal_choristers').insert(
          selectedChoristers.map(c => ({
            rehearsal_id: rehearsalId!,
            profile_id: c.profile_id,
            vocal_role: c.vocal_role,
          }))
        )
        if (choristersErr) {
          setError(`Erreur choristes : ${choristersErr.message} (code: ${choristersErr.code})`)
          setLoading(false)
          return
        }
      }

      // Programmation du culte
      await supabase.from('service_program_items').delete().eq('rehearsal_id', rehearsalId)
      const validProgramItems = programItems.filter(it => it.label.trim() !== '')
      if (validProgramItems.length > 0) {
        const { error: programErr } = await supabase.from('service_program_items').insert(
          validProgramItems.map((it, i) => ({
            rehearsal_id:   rehearsalId!,
            order_index:    i,
            item_type:      it.item_type,
            label:          it.label.trim(),
            profile_id:     it.assignee_mode === 'member' ? it.profile_id : null,
            external_name:  it.assignee_mode === 'external' ? it.external_name.trim() : null,
            external_email: it.assignee_mode === 'external' ? (it.external_email.trim() || null) : null,
            external_phone: it.assignee_mode === 'external' ? (it.external_phone.trim() || null) : null,
            note:           it.note.trim() || null,
          }))
        )
        if (programErr) {
          setError(`Erreur programmation du culte : ${programErr.message} (code: ${programErr.code})`)
          setLoading(false)
          return
        }
      }

      // Personnes en service = choristes sélectionnés ∪ responsables (internes + externes) de la programmation
      const internalProgramAssignees = validProgramItems
        .filter(it => it.assignee_mode === 'member' && it.profile_id)
        .map(it => ({ profile_id: it.profile_id!, label: it.label.trim() }))
      const externalProgramAssignees = validProgramItems
        .filter(it => it.assignee_mode === 'external' && it.external_name.trim())
        .map(it => ({
          label: it.label.trim(),
          external_name: it.external_name.trim(),
          external_email: it.external_email.trim() || null,
          external_phone: it.external_phone.trim() || null,
        }))
      const servicePeople = mergeServiceRecipients(selectedChoristers, internalProgramAssignees, externalProgramAssignees)

      // Email notifications
      if (form.notify_email && servicePeople.length > 0) {
        await fetch('/api/rehearsals/notify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rehearsal_id: rehearsalId }),
        })
      }

      // WhatsApp links — build and show panel instead of closing
      if (form.notify_whatsapp && servicePeople.length > 0) {
        const songList = selectedSongs.map((sid, i) => {
          const song = songs.find(s => s.id === sid)
          return { title: song?.title ?? '?', order_index: i }
        })
        const targets = servicePeople.map(person => {
          if (person.profile_id) {
            const profile = choristers.find(c => c.id === person.profile_id)
            return {
              profile_id: person.profile_id,
              full_name: profile?.full_name ?? person.profile_id,
              phone: profile?.phone,
              vocal_role: person.role_labels.join(', '),
              kind: 'internal' as const,
            }
          }
          return {
            profile_id: person.key,
            full_name: person.external_name ?? 'Invité',
            phone: person.external_phone,
            vocal_role: person.role_labels.join(', '),
            kind: 'external' as const,
          }
        })
        const externalPublicUrl = (form.public_access_enabled && currentPublicToken)
          ? `${APP_URL}/public/programme/${currentPublicToken}`
          : null
        const links = buildWhatsAppLinks({
          targets,
          starts_at: payload.starts_at,
          location: payload.location,
          notes: payload.notes,
          songs: songList,
          hasProgram: validProgramItems.length > 0,
          externalPublicUrl,
        })
        setWhatsappLinks(links)
        setLoading(false)
        router.refresh()
        return  // stay open to show the WhatsApp panel
      }
    }

    setLoading(false)
    setOpen(false)
    router.refresh()
  }

  async function handleDelete() {
    if (!rehearsal || !confirm('Supprimer cette répétition ?')) return
    await supabase.from('rehearsals').delete().eq('id', rehearsal.id)
    router.refresh()
  }

  function publicUrlFor(token: string) {
    return `${APP_URL}/public/programme/${token}`
  }

  async function copyPublicLink() {
    if (!publicToken) return
    const url = publicUrlFor(publicToken)
    try {
      await navigator.clipboard.writeText(url)
      setCopyFeedback('✓ Lien copié !')
    } catch {
      setCopyFeedback(url)
    }
    setTimeout(() => setCopyFeedback(''), 3000)
  }

  async function regenerateToken() {
    if (!rehearsal) return
    if (!confirm("Régénérer le lien public ? L'ancien lien cessera de fonctionner immédiatement.")) return
    const newToken = crypto.randomUUID()
    const { error: err } = await supabase.from('rehearsals').update({ public_token: newToken }).eq('id', rehearsal.id)
    if (err) { setError(`Erreur : ${err.message}`); return }
    setPublicToken(newToken)
    setCopyFeedback('✓ Lien régénéré')
    setTimeout(() => setCopyFeedback(''), 3000)
    router.refresh()
  }

  // text-base (16px) sur mobile pour éviter le zoom automatique de Safari iOS au focus,
  // text-sm (14px) conservé à partir de sm: pour garder la densité visuelle du bureau.
  const inputCls = "w-full border border-[#E2B36A]/60 rounded-lg px-3 py-2 bg-[#FBF6EC] text-[#5A3318] focus:outline-none focus:ring-2 focus:ring-[#B87333]/40 text-base sm:text-sm"
  const selectCls = "border border-[#E2B36A]/50 rounded px-2 py-1 text-sm sm:text-xs bg-[#FBF6EC] text-[#5A3318]"

  // ── Collapsed states ──────────────────────────────────────────────────────────
  if (editMode && !open) {
    return (
      <div className="flex gap-2">
        <button onClick={() => setOpen(true)} className="text-xs border border-[#B87333]/40 text-[#B87333] px-2 py-1 rounded hover:bg-[#B87333]/10">Modifier</button>
        <button onClick={handleDelete} className="text-xs border border-red-300 text-red-500 px-2 py-1 rounded hover:bg-red-50">Supprimer</button>
      </div>
    )
  }

  if (!editMode && !open) {
    return (
      <button onClick={() => setOpen(true)} className="bg-[#B87333] hover:bg-[#5A3318] text-white font-cinzel text-sm px-4 py-2 rounded-lg transition-colors">
        + Nouvelle répétition
      </button>
    )
  }

  // ── Overlay plein écran : le formulaire ne dépend plus de la place disponible
  // dans la rangée flex où se trouve le bouton déclencheur (c'est ce qui causait
  // le débordement horizontal sur mobile). ──────────────────────────────────────
  return (
    <div
      className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-black/50 sm:p-4"
      onClick={() => setOpen(false)}
    >
      <div
        className="bg-[#FBF6EC] w-full h-dvh sm:h-auto sm:w-full sm:max-w-2xl sm:max-h-[90vh] sm:rounded-2xl shadow-2xl flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        {/* Header (fixe) */}
        <div className="flex-shrink-0 flex items-center justify-between gap-3 px-4 sm:px-5 py-3 border-b border-[#E2B36A]/40">
          <h3 className="font-cinzel font-bold text-[#5A3318]">
            {rehearsal ? 'Modifier la répétition' : 'Nouvelle répétition'}
          </h3>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="Fermer"
            className="text-[#B87333] hover:text-[#5A3318] text-xl leading-none px-1"
          >
            ✕
          </button>
        </div>

        {/* ── WhatsApp panel (post-save) ── */}
        {whatsappLinks ? (
          <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4">
            <div className="flex items-center gap-2 mb-4">
              <span className="text-green-600 text-lg">✓</span>
              <h3 className="font-cinzel font-bold text-[#5A3318]">Répétition enregistrée</h3>
            </div>

            <div className="border border-green-200 bg-green-50 rounded-xl overflow-hidden">
              <div className="bg-[#25D366] px-4 py-2.5 flex items-center gap-2">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="white">
                  <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/>
                </svg>
                <span className="font-cinzel text-white text-sm font-semibold tracking-wide">
                  Notifications WhatsApp ({whatsappLinks.filter(l => !l.missingPhone).length})
                </span>
              </div>

              <div className="p-3 space-y-2">
                {whatsappLinks.filter(l => !l.missingPhone).map(link => (
                  <a
                    key={link.profile_id}
                    href={link.url!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-between gap-3 bg-white border border-green-200 rounded-lg px-3 py-2.5 hover:bg-green-50 transition-colors group"
                  >
                    <div className="min-w-0">
                      <span className="text-sm font-semibold text-[#5A3318]">{link.full_name}</span>
                      <span className="text-xs text-[#B87333]/70 ml-2">{link.vocal_role}</span>
                      <span className="text-xs text-gray-400 ml-2">{link.phone}</span>
                    </div>
                    <span className="text-xs font-semibold text-[#25D366] group-hover:underline whitespace-nowrap">
                      Envoyer WhatsApp →
                    </span>
                  </a>
                ))}

                {whatsappLinks.some(l => l.missingPhone) && (
                  <div className="mt-2 border-t border-green-100 pt-2 space-y-1">
                    <p className="text-xs font-semibold text-amber-600 mb-1">⚠ Numéro manquant</p>
                    {whatsappLinks.filter(l => l.missingPhone).map(link => (
                      <div key={link.profile_id} className="flex items-center gap-2 px-3 py-1.5 bg-amber-50 border border-amber-200 rounded-lg">
                        <span className="text-xs text-amber-700">
                          Aucun numéro WhatsApp pour <strong>{link.full_name}</strong>
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <button
              onClick={() => { setWhatsappLinks(null); setOpen(false) }}
              className="mt-4 w-full border border-[#E2B36A] text-[#B87333] text-sm px-3 py-2 rounded-lg hover:bg-[#E2B36A]/20"
            >
              Terminer
            </button>
          </div>
        ) : (
          // ── Form (scrollable) ──────────────────────────────────────────────────
          <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-3">

            <FormSection title="Informations générales">
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-[#5A3318] mb-1">Titre (optionnel)</label>
                  <input className={inputCls} value={form.title} onChange={e => setField('title', e.target.value)} placeholder="ex: Répétition générale, Culte du dimanche..." />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[#5A3318] mb-1">Date et heure *</label>
                    <input type="datetime-local" className={inputCls} value={form.starts_at} onChange={e => setField('starts_at', e.target.value)} required />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#5A3318] mb-1">Lieu</label>
                    <input className={inputCls} value={form.location} onChange={e => setField('location', e.target.value)} placeholder="ex: Salle de répétition" />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#5A3318] mb-1">Notes</label>
                  <textarea className={`${inputCls} h-16 resize-none`} value={form.notes} onChange={e => setField('notes', e.target.value)} />
                </div>
              </div>
            </FormSection>

            <FormSection title="Chants au programme" subtitle={`${selectedSongs.length} sélectionné${selectedSongs.length > 1 ? 's' : ''}`}>
              <div className="max-h-40 overflow-y-auto space-y-1 border border-[#E2B36A]/40 rounded-lg p-2 bg-white/50">
                {songs.length === 0 && <p className="text-xs text-[#B87333]/60 italic px-2">Aucun chant disponible</p>}
                {songs.map(s => (
                  <label key={s.id} className="flex items-center gap-2 text-sm cursor-pointer hover:bg-[#E2B36A]/10 px-2 py-1.5 rounded">
                    <input type="checkbox" checked={selectedSongs.includes(s.id)}
                      onChange={() => setSelectedSongs(prev => prev.includes(s.id) ? prev.filter(x => x !== s.id) : [...prev, s.id])}
                      className="accent-[#B87333] w-4 h-4 flex-shrink-0" />
                    <span className="text-[#5A3318]">{s.title}</span>
                  </label>
                ))}
              </div>
            </FormSection>

            <FormSection title="Choristes en service" subtitle="Sélectionnez les choristes qui seront en service pour ce culte ou cette répétition.">
              {choristers.length === 0 && (
                <p className="text-xs text-[#B87333]/60 italic">Aucun membre actif trouvé.</p>
              )}
              <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                {choristers.map(c => {
                  const sel = selectedChoristers.find(x => x.profile_id === c.id)
                  const isChecked = !!sel
                  return (
                    <div key={c.id} className={`rounded-lg border transition-colors ${isChecked ? 'border-[#B87333]/60 bg-[#B87333]/5' : 'border-[#E2B36A]/30 bg-white/50'}`}>
                      <label className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 cursor-pointer">
                        <input type="checkbox" checked={isChecked} onChange={() => toggleChorister(c.id)} className="accent-[#B87333] w-4 h-4 flex-shrink-0" />
                        <div className="flex-1 min-w-[8rem]">
                          <span className="text-sm font-semibold text-[#5A3318]">{c.full_name}</span>
                          {c.phone
                            ? <span className="text-xs text-[#B87333]/60 ml-2">{c.phone}</span>
                            : isChecked && <span className="text-xs text-amber-500 ml-2 italic">pas de tél.</span>
                          }
                        </div>
                        {isChecked && (
                          <select
                            value={sel.vocal_role}
                            onChange={e => setChoristerRole(c.id, e.target.value as VocalRole)}
                            onClick={e => e.stopPropagation()}
                            className={selectCls}
                          >
                            {VOCAL_ROLES.map(r => <option key={r} value={r}>{r}</option>)}
                          </select>
                        )}
                      </label>
                    </div>
                  )
                })}
              </div>
            </FormSection>

            <FormSection title="Programmation du culte" subtitle="Ordre du service — assignez un responsable (membre ou invité) pour chaque élément.">
              <ServiceProgramEditor
                items={programItems}
                onChange={setProgramItems}
                choristers={choristers.map(c => ({ id: c.id, full_name: c.full_name }))}
              />
            </FormSection>

            <FormSection title="Notifications et partage public">
              <div className="space-y-3">
                {/* Email */}
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={form.notify_email}
                    onChange={e => setField('notify_email', e.target.checked)}
                    className="accent-[#9C3D6E] w-4 h-4 flex-shrink-0"
                  />
                  <span className="text-sm text-[#5A3318] flex items-center gap-1.5">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-[#9C3D6E] flex-shrink-0">
                      <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/>
                      <polyline points="22,6 12,13 2,6"/>
                    </svg>
                    Envoyer une notification email aux personnes en service (choristes + programmation)
                  </span>
                </label>

                {/* WhatsApp */}
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={form.notify_whatsapp}
                    onChange={e => setField('notify_whatsapp', e.target.checked)}
                    className="accent-[#25D366] w-4 h-4 flex-shrink-0"
                  />
                  <span className="text-sm text-[#5A3318] flex items-center gap-1.5">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="#25D366" className="flex-shrink-0">
                      <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/>
                    </svg>
                    Envoyer une notification WhatsApp aux personnes en service (choristes + programmation)
                  </span>
                </label>

                <div className="border-t border-[#E2B36A]/30 pt-3 space-y-2">
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={form.public_access_enabled}
                      onChange={e => setField('public_access_enabled', e.target.checked)}
                      className="accent-[#B87333] w-4 h-4 flex-shrink-0"
                    />
                    <span className="text-sm text-[#5A3318] font-medium">
                      Autoriser l&apos;accès public à cette programmation
                    </span>
                  </label>
                  <p className="text-xs text-[#B87333]/70 pl-6">
                    Permet à un invité externe (sans compte) de consulter la programmation et les chants,
                    via un lien secret — sans voir les coordonnées des membres.
                  </p>

                  {form.public_access_enabled && (
                    publicToken ? (
                      <div className="pl-6 flex flex-wrap items-center gap-2 pt-1">
                        <button type="button" onClick={copyPublicLink}
                          className="text-xs bg-[#B87333] hover:bg-[#5A3318] text-white px-3 py-1.5 rounded-lg transition-colors">
                          🔗 Copier le lien public
                        </button>
                        <button type="button" onClick={regenerateToken}
                          className="text-xs border border-[#E2B36A]/60 text-[#B87333] px-3 py-1.5 rounded-lg hover:bg-[#E2B36A]/20 transition-colors">
                          ↺ Régénérer le lien
                        </button>
                        {copyFeedback && <span className="text-xs text-green-700">{copyFeedback}</span>}
                      </div>
                    ) : (
                      <p className="text-xs text-[#B87333]/60 italic pl-6">
                        Le lien sera disponible après l&apos;enregistrement — rouvrez « Modifier » pour le copier.
                      </p>
                    )
                  )}

                  {!form.public_access_enabled && programItems.some(it => it.assignee_mode === 'external') && (
                    <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 mt-1">
                      ⚠ Un invité externe est assigné à la programmation mais l&apos;accès public n&apos;est pas activé —
                      il ne recevra pas de lien pour la consulter.
                    </p>
                  )}
                </div>
              </div>
            </FormSection>

            {error && <p className="text-red-600 text-sm">{error}</p>}

            {/* Barre d'action — reste visible en bas pendant le défilement du formulaire */}
            <div
              className="sticky bottom-0 -mx-4 sm:-mx-5 px-4 sm:px-5 pt-3 pb-3 bg-[#FBF6EC] border-t border-[#E2B36A]/40 flex gap-2"
              style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
            >
              <button type="submit" disabled={loading}
                className="bg-[#B87333] hover:bg-[#5A3318] text-white text-sm px-4 py-2.5 rounded-lg transition-colors disabled:opacity-60 flex-1 sm:flex-none">
                {loading ? 'Enregistrement...' : 'Enregistrer'}
              </button>
              <button type="button" onClick={() => setOpen(false)}
                className="border border-[#E2B36A] text-[#B87333] text-sm px-4 py-2.5 rounded-lg hover:bg-[#E2B36A]/20 flex-1 sm:flex-none">
                Annuler
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
