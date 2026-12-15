-- 進捗の共有に使う Neon（Postgres）の表。api/room.js が読み書きする。
CREATE TABLE IF NOT EXISTS rooms (
  id text PRIMARY KEY,                -- 共有の ID（リンクの #r=…）
  admin_hash text NOT NULL,           -- 管理用の鍵の sha256（鍵そのものは保存しない）
  name text NOT NULL,
  snapshot jsonb NOT NULL,            -- 掲示場の一覧と、班ごとのルート
  members jsonb NOT NULL DEFAULT '{}', -- 班 → 担当者名（管理用の鍵があるときだけ返す）
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 掲示場ごとの記録（1か所1行）。status: done 貼った / missing 見つからない（note に理由） / hold 保留
CREATE TABLE IF NOT EXISTS progress (
  room_id text NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  number text NOT NULL,
  done_at timestamptz NOT NULL DEFAULT now(),
  team integer,
  status text NOT NULL DEFAULT 'done' CHECK (status IN ('done', 'missing', 'hold')),
  note text,
  PRIMARY KEY (room_id, number)
);
