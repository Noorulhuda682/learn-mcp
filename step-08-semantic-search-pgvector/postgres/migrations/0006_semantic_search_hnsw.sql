-- 0006_semantic_search_hnsw.sql
-- Approximate nearest-neighbour index for semantic policy search.
-- Safe to run multiple times (idempotent) on shared and dedicated databases.
--
-- Adds:
--   1. An HNSW index on policy_passages.embedding using vector_cosine_ops, so
--      `ORDER BY embedding <=> $1` can use the same cosine distance operator as
--      the search query.
--   2. Nothing on products.description_embedding on purpose: find_products uses
--      a hybrid OR of full-text and vector matches ordered by word match first,
--      which cannot use a vector index, and per-company catalogues are small.
--      Revisit if a catalogue grows large or a vector-only query path is added.
--
-- HNSW is approximate: it speeds up nearest-neighbour scans on large tables at
-- a small cost in recall. On small tables PostgreSQL still chooses an exact
-- index scan (the company primary key) or a sequential scan when that is cheaper.
-- pgvector stores a copy of each vector in the index, so the index costs roughly
-- 4 KB plus graph overhead per passage.

CREATE INDEX IF NOT EXISTS idx_policy_passages_embedding_hnsw
  ON public.policy_passages
  USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);
