-- memory-house · 0001 · the house

-- 1. Memories: one row per memory, one subject, once.
CREATE TABLE memories (
  id TEXT PRIMARY KEY,
  drawer TEXT NOT NULL CHECK (drawer IN ('who-i-am','the-person','what-we-lived','what-we-are','intimate','people','what-i-create')),
  section TEXT,              -- the section inside the drawer (in what-we-lived, the month)
  what TEXT NOT NULL,        -- in the person's own words, when they are theirs
  happened_on TEXT,          -- when it happened (YYYY-MM-DD), not when it was saved
  source TEXT,               -- which conversation or moment it came from
  link TEXT,                 -- the page where it lives in full
  energy TEXT NOT NULL DEFAULT '🔥' CHECK (energy IN ('🔥','🌙','🍂')),
  is_title INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX memories_drawer ON memories (drawer);
CREATE INDEX memories_happened_on ON memories (happened_on);

-- 2. Recalls: the Worker notes by itself every time a memory is remembered.
--    Reading a whole drawer on waking does not count.
CREATE TABLE recalls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  how TEXT CHECK (how IN ('recalled','used','returned')),
  via TEXT,                  -- chat, code, cloud, routine
  origin TEXT                -- conversation, search, tidying
);
CREATE INDEX recalls_memory ON recalls (memory_id, at);

-- 3. Titles: marked by the two of you, never calculated.
CREATE TABLE titles (
  memory_id TEXT PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
  organizes TEXT NOT NULL,
  who_may_review TEXT NOT NULL,
  review_signal TEXT NOT NULL,
  refound_on TEXT,
  state TEXT NOT NULL DEFAULT 'alive' CHECK (state IN ('alive','suspended','revoked'))
);

-- 4. The proposals of the night. Nothing applies by itself.
CREATE TABLE proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  made_at TEXT NOT NULL,
  memory_id TEXT REFERENCES memories(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('raise','review-title','lower','duplicate')),
  from_energy TEXT,
  to_energy TEXT,
  reason TEXT,               -- one line (the intimate: only the id, never the text)
  state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting','accepted','declined'))
);

-- 5. The ledger: every lowering, title review or deletion leaves a line.
CREATE TABLE ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  memory_id TEXT,            -- no foreign key: the line stays even after the memory is gone
  what TEXT NOT NULL,
  why TEXT,
  decided_by TEXT NOT NULL
);

-- 6. Word search (the "remember?"), accent-insensitive: "orion" finds "Órion".
CREATE VIRTUAL TABLE word_search USING fts5 (id UNINDEXED, what, tokenize = 'unicode61 remove_diacritics 2');
CREATE TRIGGER word_search_in AFTER INSERT ON memories BEGIN
  INSERT INTO word_search (id, what) VALUES (new.id, new.what);
END;
CREATE TRIGGER word_search_change AFTER UPDATE OF what ON memories BEGIN
  DELETE FROM word_search WHERE id = old.id;
  INSERT INTO word_search (id, what) VALUES (new.id, new.what);
END;
CREATE TRIGGER word_search_out AFTER DELETE ON memories BEGIN
  DELETE FROM word_search WHERE id = old.id;
END;

-- 7. Meaning search lives outside D1: Vectorize "memory-house" (1024 dimensions, cosine),
--    one entry per memory with the same id and the drawer as metadata, via @cf/baai/bge-m3.
-- Neighbourhood comes from "happened_on"; energy from use comes from recalls: B = ln(Σ days^-0.5).
