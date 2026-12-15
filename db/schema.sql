-- 進捗の共有に使う Neon（Postgres）の表。api/room.js と api/photo.js が読み書きする。
CREATE TABLE IF NOT EXISTS rooms (
  id text PRIMARY KEY,                -- 共有の ID（リンクの #r=…）
  admin_hash text NOT NULL,           -- 管理用の鍵の sha256（鍵そのものは保存しない）
  name text NOT NULL,
  snapshot jsonb NOT NULL,            -- 掲示場の一覧と、班ごとのルート
  members jsonb NOT NULL DEFAULT '{}', -- 班 → [リーダー, メンバー, ...]（リーダーだけは全員に見せる）
  starts jsonb NOT NULL DEFAULT '{}',  -- 班 → 出発した時刻（ms）
  notice text,                         -- 全班へのお知らせ（管理画面から）
  notice_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 掲示場ごとの記録（1か所1行）。status: done 貼った / missing 見つからない（note に理由） / hold 保留
-- place は位置（緯度,経度を小数4桁）。番号が変わっても、次の選挙で同じ場所の記録を探せるように。
-- interval_sec は、同じ班の前の記録（または出発）からの時間（移動を含む）。
CREATE TABLE IF NOT EXISTS progress (
  room_id text NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  number text NOT NULL,
  done_at timestamptz NOT NULL DEFAULT now(),
  team integer,
  status text NOT NULL DEFAULT 'done' CHECK (status IN ('done', 'missing', 'hold')),
  note text,
  place text,
  interval_sec integer,
  PRIMARY KEY (room_id, number)
);
CREATE INDEX IF NOT EXISTS progress_place_idx ON progress (place);

-- あとから入れる、掲示場の写真・周りの状況・かかった時間（共有が消えても、次回の参考に残す）
CREATE TABLE IF NOT EXISTS board_notes (
  id bigserial PRIMARY KEY,
  room_id text REFERENCES rooms(id) ON DELETE SET NULL,
  place text NOT NULL,
  number text,
  team integer,
  conditions jsonb NOT NULL DEFAULT '[]',
  difficulty smallint CHECK (difficulty BETWEEN 1 AND 5), -- 貼る難しさ（1 とても簡単 〜 5 とても難しい）
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS board_notes_place_idx ON board_notes (place);

CREATE TABLE IF NOT EXISTS board_photos (
  id text PRIMARY KEY,
  note_id bigint NOT NULL REFERENCES board_notes(id) ON DELETE CASCADE,
  place text NOT NULL,
  mime text NOT NULL,
  data bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS board_photos_note_idx ON board_photos (note_id);
