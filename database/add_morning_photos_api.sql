-- 官网拉取「某项目某日早上现场照片」：补齐晨检字段 + 项目级只读 token。
-- 幂等，可重复执行。
-- 「早上」= photos.photo_category = 'morning'（现场照片页 Morning Check-in），不是时钟窗口。

-- 代码上传路径已经在用这些列，仓库旧脚本可能没建过。
ALTER TABLE photos ADD COLUMN IF NOT EXISTS photo_category VARCHAR(50) DEFAULT 'general';
ALTER TABLE photos ADD COLUMN IF NOT EXISTS work_item_name VARCHAR(200);
ALTER TABLE photos ADD COLUMN IF NOT EXISTS report_date DATE;
ALTER TABLE photos ADD COLUMN IF NOT EXISTS uploader_name VARCHAR(100);
ALTER TABLE photos ADD COLUMN IF NOT EXISTS reason TEXT;

CREATE INDEX IF NOT EXISTS idx_photos_project_morning
  ON photos (project_id, photo_category, report_date);

-- 项目级只读 token（给 mira 等对外站，不把业主 JWT 发出去）。
-- expires_at NULL = 不过期；revoked_at 非空 = 已吊销。
CREATE TABLE IF NOT EXISTS project_read_tokens (
  id          SERIAL PRIMARY KEY,
  token       VARCHAR(64) UNIQUE NOT NULL,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  scope       VARCHAR(40) NOT NULL DEFAULT 'morning_photos',
  label       VARCHAR(100),
  created_by  INTEGER REFERENCES users(id),
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  expires_at  TIMESTAMPTZ,
  revoked_at  TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_project_read_tokens_token
  ON project_read_tokens(token);
CREATE INDEX IF NOT EXISTS idx_project_read_tokens_project
  ON project_read_tokens(project_id);
