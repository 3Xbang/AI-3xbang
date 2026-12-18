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
  ph.project_id,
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
WHERE ph.project_id = ANY($1::int[])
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

function nameBlob(name) {
  if (!name) return '';
  if (typeof name === 'string') return name.toLowerCase();
  if (typeof name === 'object') {
    return [name.zh, name.th, name.en].filter(Boolean).join(' ').toLowerCase();
  }
  return String(name).toLowerCase();
}

// Kingston 2026-12-18：施工项目「3-room pool mira NO.1」是 3 卧室；「2-room」是 2 卧室。
function inferBedroom(name) {
  const s = nameBlob(name);
  if (/3\s*-?\s*room|3\s*br|3-bed|three\s*bed|三卧|三房/.test(s)) return 3;
  if (/2\s*-?\s*room|2\s*br|2-bed|two\s*bed|两卧|两房/.test(s)) return 2;
  return null;
}

function isMiraNo1(name) {
  const s = nameBlob(name);
  return /\bmira\b/.test(s) && /no\.?\s*1\b/.test(s);
}

function shouldGroupAsNo1Pair(primary, other) {
  if (!primary || !other) return false;
  if (Number(primary.id) === Number(other.id)) return true;
  if (!isMiraNo1(primary.name) || !isMiraNo1(other.name)) return false;
  const a = inferBedroom(primary.name);
  const b = inferBedroom(other.name);
  return (a === 2 || a === 3) && (b === 2 || b === 3);
}

function tagWorkItem(workItem, bedroom) {
  const raw = workItem ? String(workItem).trim() : '';
  if (bedroom === 3) {
    if (/(3\s*br|3-bed|3 bed|three bed|三卧|三房)/i.test(raw)) return raw || '3BR';
    return raw ? '3BR ' + raw : '3BR';
  }
  if (bedroom === 2) {
    if (/(2\s*br|2-bed|2 bed|two bed|两卧|两房)/i.test(raw)) return raw || '2BR';
    return raw ? '2BR ' + raw : '2BR';
  }
  return raw || null;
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

function shapeMorningPhoto(row, baseUrl, bedroom) {
  const hasProcess = row.master_code || row.process_code || row.floor_no != null;
  const beds = bedroom == null ? null : bedroom;
  return {
    id: row.id,
    project_id: row.project_id == null ? null : Number(row.project_id),
    url: absolutePhotoUrl(row.photo_url, baseUrl),
    taken_at: row.upload_time ? new Date(row.upload_time).toISOString() : null,
    report_date: row.report_date || null,
    photo_category: row.photo_category || MORNING_CATEGORY,
    bedroom: beds,
    work_item: tagWorkItem(row.work_item_name, beds),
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

function buildMorningPhotosPayload({ project, date, rows, baseUrl, bedroomByProjectId }) {
  const map = bedroomByProjectId || {};
  const photos = (rows || []).map(r => {
    const pid = r.project_id == null ? project.id : r.project_id;
    const bedroom = map[String(pid)] != null ? map[String(pid)] : inferBedroom(project.name);
    return shapeMorningPhoto({ ...r, project_id: pid }, baseUrl, bedroom);
  });
  const bedrooms = { 2: 0, 3: 0 };
  photos.forEach(p => {
    if (p.bedroom === 2) bedrooms[2] += 1;
    if (p.bedroom === 3) bedrooms[3] += 1;
  });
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
      status: project.status || null,
      bedroom: inferBedroom(project.name)
    },
    count: photos.length,
    bedrooms,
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
  projectName,
  inferBedroom,
  isMiraNo1,
  shouldGroupAsNo1Pair,
  tagWorkItem
};
