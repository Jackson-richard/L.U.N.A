-- ============================================================================
-- L.U.N.A. Phase 6: Intelligent Long-Term Memory Engine
-- Target: Supabase PostgreSQL + pgvector + Row Level Security (RLS)
-- Idempotent migration: safe to run in Supabase SQL Editor or migration runner.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;
SET search_path TO public, extensions;

-- ----------------------------------------------------------------------------
-- Shared trigger helper for updated_at timestamps
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. memories: Core structured user-owned long-term memory records
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.memories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (
    category IN (
      'EPISODIC',
      'SEMANTIC',
      'PREFERENCE',
      'PROCEDURAL',
      'GOAL',
      'INSTRUCTION',
      'RELATIONSHIP'
    )
  ),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 240),
  content text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 4000),
  summary text,
  tags text[] NOT NULL DEFAULT '{}',
  importance real NOT NULL DEFAULT 0.5 CHECK (importance >= 0.0 AND importance <= 1.0),
  confidence real NOT NULL DEFAULT 0.8 CHECK (confidence >= 0.0 AND confidence <= 1.0),
  source_type text NOT NULL DEFAULT 'explicit' CHECK (
    source_type IN ('explicit', 'conversation', 'voice', 'proactive', 'task_pattern', 'import')
  ),
  source_conversation_id text,
  pinned boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active' CHECK (
    status IN ('active', 'archived', 'superseded', 'deleted')
  ),
  superseded_by uuid REFERENCES public.memories(id) ON DELETE SET NULL,
  access_count integer NOT NULL DEFAULT 0 CHECK (access_count >= 0),
  last_accessed_at timestamptz,
  expires_at timestamptz,
  content_hash text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_memories_user_status_category
  ON public.memories (user_id, status, category);

CREATE INDEX IF NOT EXISTS idx_memories_user_pinned_updated
  ON public.memories (user_id, pinned DESC, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_memories_user_content_hash
  ON public.memories (user_id, content_hash);

CREATE INDEX IF NOT EXISTS idx_memories_user_expires
  ON public.memories (user_id, expires_at)
  WHERE expires_at IS NOT NULL;

DROP TRIGGER IF EXISTS trg_memories_updated_at ON public.memories;
CREATE TRIGGER trg_memories_updated_at
  BEFORE UPDATE ON public.memories
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. memory_embeddings: Vector index linked 1:1 to memories
-- Dimensions match Gemini gemini-embedding-001 configured with output_dimensionality=768
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.memory_embeddings (
  memory_id uuid PRIMARY KEY REFERENCES public.memories(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  model_name text NOT NULL,
  dimensions integer NOT NULL CHECK (dimensions = 768),
  content_hash text NOT NULL,
  embedding vector(768) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_memory_embeddings_user
  ON public.memory_embeddings (user_id);

CREATE INDEX IF NOT EXISTS idx_memory_embeddings_hnsw_cosine
  ON public.memory_embeddings
  USING hnsw (embedding vector_cosine_ops);

DROP TRIGGER IF EXISTS trg_memory_embeddings_updated_at ON public.memory_embeddings;
CREATE TRIGGER trg_memory_embeddings_updated_at
  BEFORE UPDATE ON public.memory_embeddings
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 3. memory_sources: Provenance trail back to conversations / tasks / voice
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.memory_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  memory_id uuid NOT NULL REFERENCES public.memories(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  source_kind text NOT NULL CHECK (
    source_kind IN ('conversation_turn', 'task_event', 'voice_turn', 'manual_entry')
  ),
  source_ref text,
  excerpt text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_memory_sources_memory
  ON public.memory_sources (user_id, memory_id);

-- ----------------------------------------------------------------------------
-- 4. memory_preferences: Per-user privacy & retention controls
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.memory_preferences (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  memory_enabled boolean NOT NULL DEFAULT true,
  auto_extract_enabled boolean NOT NULL DEFAULT true,
  explicit_only_mode boolean NOT NULL DEFAULT false,
  require_sensitive_confirmation boolean NOT NULL DEFAULT true,
  cloud_sync_enabled boolean NOT NULL DEFAULT true,
  retention_days integer CHECK (retention_days IS NULL OR retention_days > 0),
  excluded_categories text[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_memory_preferences_updated_at ON public.memory_preferences;
CREATE TRIGGER trg_memory_preferences_updated_at
  BEFORE UPDATE ON public.memory_preferences
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 5. memory_sync_state: Multi-device incremental sync watermarks
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.memory_sync_state (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  device_id text NOT NULL CHECK (char_length(device_id) BETWEEN 1 AND 128),
  last_synced_at timestamptz,
  cursor_token text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, device_id)
);

DROP TRIGGER IF EXISTS trg_memory_sync_state_updated_at ON public.memory_sync_state;
CREATE TRIGGER trg_memory_sync_state_updated_at
  BEFORE UPDATE ON public.memory_sync_state
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 6. memory_deletion_records: Tombstones for offline cache reconciliation
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.memory_deletion_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  memory_id uuid NOT NULL,
  reason text NOT NULL DEFAULT 'user_deleted',
  deleted_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_memory_deletions_user_deleted_at
  ON public.memory_deletion_records (user_id, deleted_at DESC);

-- ----------------------------------------------------------------------------
-- Row Level Security (Strict user_id = auth.uid() isolation across every table)
-- ----------------------------------------------------------------------------
ALTER TABLE public.memories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memory_embeddings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memory_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memory_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memory_sync_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memory_deletion_records ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS memories_user_isolation ON public.memories;
CREATE POLICY memories_user_isolation
  ON public.memories
  FOR ALL
  TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS memory_embeddings_user_isolation ON public.memory_embeddings;
CREATE POLICY memory_embeddings_user_isolation
  ON public.memory_embeddings
  FOR ALL
  TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS memory_sources_user_isolation ON public.memory_sources;
CREATE POLICY memory_sources_user_isolation
  ON public.memory_sources
  FOR ALL
  TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS memory_preferences_user_isolation ON public.memory_preferences;
CREATE POLICY memory_preferences_user_isolation
  ON public.memory_preferences
  FOR ALL
  TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS memory_sync_state_user_isolation ON public.memory_sync_state;
CREATE POLICY memory_sync_state_user_isolation
  ON public.memory_sync_state
  FOR ALL
  TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS memory_deletion_records_user_isolation ON public.memory_deletion_records;
CREATE POLICY memory_deletion_records_user_isolation
  ON public.memory_deletion_records
  FOR ALL
  TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

-- ----------------------------------------------------------------------------
-- Vector Semantic Retrieval RPC (SECURITY INVOKER preserves RLS)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.match_memories(
  p_user_id uuid,
  p_query_embedding vector(768),
  p_match_count integer DEFAULT 15,
  p_categories text[] DEFAULT NULL,
  p_min_similarity double precision DEFAULT 0.25,
  p_include_archived boolean DEFAULT false
)
RETURNS TABLE (
  id uuid,
  user_id uuid,
  category text,
  title text,
  content text,
  summary text,
  tags text[],
  importance real,
  confidence real,
  source_type text,
  source_conversation_id text,
  pinned boolean,
  status text,
  superseded_by uuid,
  access_count integer,
  last_accessed_at timestamptz,
  expires_at timestamptz,
  content_hash text,
  metadata jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  similarity double precision
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
  SELECT
    m.id,
    m.user_id,
    m.category,
    m.title,
    m.content,
    m.summary,
    m.tags,
    m.importance,
    m.confidence,
    m.source_type,
    m.source_conversation_id,
    m.pinned,
    m.status,
    m.superseded_by,
    m.access_count,
    m.last_accessed_at,
    m.expires_at,
    m.content_hash,
    m.metadata,
    m.created_at,
    m.updated_at,
    (1.0 - (e.embedding <=> p_query_embedding))::double precision AS similarity
  FROM public.memories m
  INNER JOIN public.memory_embeddings e
    ON e.memory_id = m.id
   AND e.user_id = m.user_id
  WHERE m.user_id = p_user_id
    AND (m.expires_at IS NULL OR m.expires_at > now())
    AND (
      (p_include_archived AND m.status IN ('active', 'archived'))
      OR (NOT p_include_archived AND m.status = 'active')
    )
    AND (p_categories IS NULL OR m.category = ANY(p_categories))
    AND (1.0 - (e.embedding <=> p_query_embedding)) >= p_min_similarity
  ORDER BY (e.embedding <=> p_query_embedding) ASC
  LIMIT GREATEST(1, LEAST(p_match_count, 50));
$$;

-- ----------------------------------------------------------------------------
-- Atomic access usage counter RPC
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_memory_access(
  p_user_id uuid,
  p_memory_ids uuid[]
)
RETURNS void
LANGUAGE sql
SECURITY INVOKER
SET search_path = public
AS $$
  UPDATE public.memories
     SET access_count = access_count + 1,
         last_accessed_at = now()
   WHERE user_id = p_user_id
     AND id = ANY(p_memory_ids);
$$;

NOTIFY pgrst, 'reload schema';
