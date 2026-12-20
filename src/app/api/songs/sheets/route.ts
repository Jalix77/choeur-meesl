import { createServerClient } from "@supabase/ssr"
import { cookies } from "next/headers"
import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { createAdminClient } from "@/lib/supabase/admin"

const BUCKET = "song-audios"
const MAX_BYTES = 20 * 1024 * 1024 // 20 Mo
const PDF_MAGIC = Buffer.from("%PDF-", "utf8")

async function getCallerProfile() {
  const cookieStore = await cookies()
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() { return cookieStore.getAll() },
        setAll() {},
      },
    }
  )
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const { data: profile } = await supabase.from("profiles").select("id, role").eq("id", user.id).single()
  return profile as { id: string; role: "admin" | "leader" | "member" } | null
}

// POST — finalise l'ajout (ou le remplacement) d'une partition PDF déjà
// téléversée directement sur Supabase Storage par le client.
//
// Le fichier lui-même ne transite jamais par cette route (il irait sinon
// buter sur la limite de taille de requête des fonctions serverless Vercel,
// ~4.5 Mo — très inférieure aux 20 Mo autorisés pour une partition) : le
// navigateur envoie les octets directement à Supabase Storage, comme pour
// l'audio. Cette route ne reçoit qu'un petit JSON, puis re-télécharge elle-
// même l'objet depuis Storage (appel sortant, non soumis à cette limite)
// pour vérifier sa signature binaire réelle (%PDF-) avant de persister la
// métadonnée — on ne se fie donc jamais à la seule extension ou au
// Content-Type déclaré par le client.
export async function POST(request: NextRequest) {
  const caller = await getCallerProfile()
  if (!caller || (caller.role !== "admin" && caller.role !== "leader")) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 403 })
  }

  const body = await request.json()
  const { song_id, storage_path, label, file_name, size_bytes, replace_id } = body as {
    song_id: string
    storage_path: string
    label: string
    file_name: string | null
    size_bytes: number | null
    replace_id?: string | null
  }

  if (!song_id || !storage_path || !label?.trim()) {
    return NextResponse.json({ error: "Champs manquants." }, { status: 400 })
  }
  if (typeof size_bytes === "number" && size_bytes > MAX_BYTES) {
    return NextResponse.json({ error: "Fichier trop volumineux (max 20 Mo)." }, { status: 400 })
  }

  // Le chemin storage doit être scopé sous le dossier du chant concerné
  // (convention `${song_id}/...` utilisée côté client à l'upload) — empêche
  // de rattacher à ce chant un objet storage appartenant à un autre chant.
  if (!storage_path.startsWith(`${song_id}/`)) {
    return NextResponse.json({ error: "Le fichier ne correspond pas au chant indiqué." }, { status: 400 })
  }

  const admin = createAdminClient()

  // Remplacement : vérifie que la fiche existe, appartient bien à ce chant et
  // est déjà une partition — avant d'écraser quoi que ce soit.
  if (replace_id) {
    const { data: existing, error: existingErr } = await admin
      .from("song_files")
      .select("id, song_id, kind")
      .eq("id", replace_id)
      .single()

    if (existingErr || !existing) {
      await admin.storage.from(BUCKET).remove([storage_path])
      return NextResponse.json({ error: "Partition à remplacer introuvable." }, { status: 404 })
    }
    if (existing.song_id !== song_id || existing.kind !== "sheet") {
      await admin.storage.from(BUCKET).remove([storage_path])
      return NextResponse.json({ error: "Cette fiche n'appartient pas au chant indiqué ou n'est pas une partition." }, { status: 400 })
    }
  }

  // Vérification du type réel du fichier (signature binaire) et de sa taille
  // réelle — jamais sur la seule extension, le Content-Type ou la taille
  // déclarés par le client au moment du téléversement.
  const { data: blob, error: downloadErr } = await admin.storage.from(BUCKET).download(storage_path)
  if (downloadErr || !blob) {
    return NextResponse.json({ error: `Fichier introuvable dans le storage : ${downloadErr?.message ?? "inconnu"}` }, { status: 400 })
  }

  if (blob.size > MAX_BYTES) {
    await admin.storage.from(BUCKET).remove([storage_path])
    return NextResponse.json({ error: "Fichier trop volumineux (max 20 Mo)." }, { status: 400 })
  }

  const head = Buffer.from(await blob.slice(0, PDF_MAGIC.length).arrayBuffer())
  const isRealPdf = head.equals(PDF_MAGIC)

  if (!isRealPdf) {
    // Nettoie l'objet invalide — on ne laisse jamais un fichier non conforme dans le bucket.
    await admin.storage.from(BUCKET).remove([storage_path])
    return NextResponse.json({ error: "Le fichier n'est pas un PDF valide (signature binaire incorrecte)." }, { status: 400 })
  }

  const realSizeBytes = blob.size

  if (replace_id) {
    const { data: row, error: dbErr } = await admin
      .from("song_files")
      .update({
        label: label.trim(),
        kind: "sheet",
        storage_path,
        file_name,
        mime_type: "application/pdf",
        size_bytes: realSizeBytes,
      })
      .eq("id", replace_id)
      .select()
      .single()

    if (dbErr) {
      await admin.storage.from(BUCKET).remove([storage_path])
      return NextResponse.json({ error: `Erreur BDD (mise à jour) : ${dbErr.message}` }, { status: 400 })
    }
    return NextResponse.json({ file: row })
  }

  const { data: row, error: dbErr } = await admin
    .from("song_files")
    .insert({
      song_id,
      label: label.trim(),
      kind: "sheet",
      storage_path,
      file_name,
      mime_type: "application/pdf",
      size_bytes: realSizeBytes,
      uploaded_by: caller.id,
    })
    .select()
    .single()

  if (dbErr) {
    await admin.storage.from(BUCKET).remove([storage_path])
    return NextResponse.json({ error: `Erreur BDD (insertion) : ${dbErr.message}` }, { status: 400 })
  }

  return NextResponse.json({ file: row })
}
