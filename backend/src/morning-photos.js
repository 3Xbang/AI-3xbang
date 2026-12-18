// 官网可拉取的「某项目某日早上现场照片」只读能力。
// 「早上」跟现场照片页的晨检分类一致：photo_category = 'morning'
// （Morning Check-in / เช้า เข้างาน），不用 05:00–10:00 时钟窗口，避免和现有上传语义冲突。
// 日期用曼谷日历日（Asia/Bangkok）；默认当天。优先匹配 photos.report_date。

const { todayInBangkok } = require('./work-calendar');

const MORNING_CATEGORY = 'morning';
const READ_SCOPE = 'morning_photos';
const TIMEZONE = 'Asia/Bangkok';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const MORNING_PHOTOS_SQL = `
SELECT
  ph.id,
  ph.photo_url,
  ph.upload_time,
  ph.report_date::text AS report_date,
  ph.photo_category,
  ph.work_item_name,
  ph.process_execution_id,
  pn.master_code,
  pn.process_code,
  pn.process_name,
  pn.floor_no
FROM photos ph
LEFT JOIN process_execution pe ON pe.id = ph.process_execution_id
LEFT JOIN process_nodes pn ON pn.id = pe.process_node_id
WHERE ph.project_id = $1
  AND LOWER(TRIM(ph.photo_category)) = $3
  AND (
    ph.report_date = $2::date
    OR (
      ph.report_date IS NULL
      AND ((ph.upload_time AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Bangkok')::date = $2::date
    )
  )
ORDER BY ph.upload_time ASC, ph.id ASC
`;

function publicBaseUrl() {
  const raw = process.env.PUBLIC_BASE_URL || process.env.FRONTEND_URL || 'https://winaii.com';
  return String(raw).replace(/\/+$/, '');
}

function absolutePhotoUrl(photoUrl, baseUrl) {
  if (!photoUrl) return null;
  const s = String(photoUrl).trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return s;
  const base = (baseUrl || publicBaseUrl()).replace(/\/+$/, '');
  const path = s.startsWith('/') ? s : '/' + s;
  return base + path;
}

function resolveDate(dateParam) {
  if (dateParam == null || dateParam === '') return todayInBangkok();
  const s = String(dateParam).trim();
  if (!DATE_RE.test(s)) {
    const err = new Error('date must be YYYY-MM-DD (Asia/Bangkok)');
    err.status = 400;
    throw err;
  }
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    const err = new Error('invalid calendar date');
    err.status = 400;
    throw err;
  }
  return s;
}

function extractReadToken(req) {
  const auth = (req.headers && (req.headers.authorization || req.headers.Authorization)) || '';
  if (/^Bearer\s+\S+/i.test(auth)) {
    return auth.replace(/^Bearer\s+/i, '').trim();
  }
  const header = req.headers && (req.headers['x-project-read-token'] || req.headers['X-Project-Read-Token']);
  if (header) return String(header).trim();
  if (req.query && req.query.token) return String(req.query.token).trim();
  return '';
}

function processName(processName) {
  if (!processName) return null;
  if (typeof processName === 'object') {
    return {
      zh: processName.zh || null,
      th: processName.th || null,
      en: processName.en || null
    };
  }
  return { zh: String(processName), th: null, en: null };
}

function shapeMorningPhoto(row, baseUrl) {
  const hasProcess = row.master_code || row.process_code || row.floor_no != null;
  return {
    id: row.id,
    url: absolutePhotoUrl(row.photo_url, baseUrl),
    taken_at: row.upload_time ? new Date(row.upload_time).toISOString() : null,
    report_date: row.report_date || null,
    photo_category: row.photo_category || MORNING_CATEGORY,
    work_item: row.work_item_name || null,
    floor_no: row.floor_no == null ? null : row.floor_no,
    process: hasProcess ? {
      code: row.master_code || row.process_code || null,
      name: processName(row.process_name),
      floor_no: row.floor_no == null ? null : row.floor_no
    } : null
  };
}

function projectName(nameJson) {
  if (!nameJson) return { zh: null, th: null };
  if (typeof nameJson === 'object') {
    return { zh: nameJson.zh || null, th: nameJson.th || null };
  }
  return { zh: String(nameJson), th: null };
}

function buildMorningPhotosPayload({ project, date, rows, baseUrl }) {
  const photos = (rows || []).map(r => shapeMorningPhoto(r, baseUrl));
  return {
    success: true,
    timezone: TIMEZONE,
    morning: {
      source: 'photo_category',
      value: MORNING_CATEGORY,
      label: 'Morning Check-in'
    },
    date,
    project: {
      id: project.id,
      name: projectName(project.name),
      status: project.status || null
    },
    count: photos.length,
    photos
  };
}

function parsePositiveInt(raw, field) {
  const n = Number.parseInt(String(raw), 10);
  if (!Number.isInteger(n) || n <= 0) {
    const err = new Error('invalid ' + (field || 'id'));
    err.status = 400;
    throw err;
  }
  return n;
}

function parseProjectId(raw) {
  return parsePositiveInt(raw, 'project id');
}

module.exports = {
  MORNING_CATEGORY,
  READ_SCOPE,
  TIMEZONE,
  MORNING_PHOTOS_SQL,
  publicBaseUrl,
  absolutePhotoUrl,
  resolveDate,
  extractReadToken,
  shapeMorningPhoto,
  buildMorningPhotosPayload,
  parsePositiveInt,
  parseProjectId,
  projectName
};
