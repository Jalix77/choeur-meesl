-- ============================================================
-- MEESL Chœur de Louange — Partitions PDF (Ressources musicales)
-- Run in Supabase SQL Editor
-- ============================================================
-- Réutilise entièrement le système existant : la table public.song_files
-- a déjà une colonne `kind` qui accepte 'sheet', le bucket Storage
-- 'song-audios' héberge déjà audio/playback, et les policies RLS
-- (sf_insert/sf_update/sf_delete : admin ou leader) s'appliquent déjà
-- à tous les kinds sans distinction.
--
-- Seul le bucket doit être mis à jour pour accepter les PDF.
-- Idempotent : peut être exécuté plusieurs fois sans effet de bord.
-- ============================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'song-audios',
  'song-audios',
  false,
  20971520,   -- 20 MB (inchangé)
  ARRAY[
    'audio/mpeg',
    'audio/mp3',
    'audio/wav',
    'audio/x-wav',
    'audio/wave',
    'audio/x-m4a',
    'audio/mp4',
    'audio/m4a',
    'application/pdf'   -- Partitions PDF
  ]
)
ON CONFLICT (id) DO UPDATE SET
  file_size_limit    = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Aucune autre modification nécessaire :
--   - storage policies (audio_select/audio_insert/audio_update/audio_delete)
--     s'appliquent déjà à bucket_id = 'song-audios' quel que soit le mime type.
--   - RLS sur public.song_files (sf_select/sf_insert/sf_update/sf_delete)
--     s'applique déjà à toutes les valeurs de `kind`, y compris 'sheet'.
