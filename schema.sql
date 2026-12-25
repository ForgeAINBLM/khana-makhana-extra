-- Everything the apps keep. coll + id is the path of one record; data is its JSON.
CREATE TABLE IF NOT EXISTS docs (coll TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (coll, id));
-- Site-wide values: rev (goes up on every change), admin_pw, admin_email, sign_key.
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
-- Order numbers already used, so no two orders share one.
CREATE TABLE IF NOT EXISTS order_ids (id TEXT PRIMARY KEY);
-- Product photos.
CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, type TEXT NOT NULL, data BLOB NOT NULL);
-- Short-lived counters that slow down password guessing and spam. Keys are scrambled, never plain addresses.
CREATE TABLE IF NOT EXISTS hits (k TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL);
INSERT OR IGNORE INTO meta (k, v) VALUES ('rev', '1');
