// 项目级只读 token + 官网拉取晨检照片。不走业主 JWT。
const crypto = require('crypto');
const express = require('express');
const router = express.Router();
const pool = require('./config/db');
const authenticate = require('./middleware-auth');
const { requirePermission, requireProjectAccess, logActivity } = require('./middleware-permissions');
const {
  MORNING_CATEGORY,
  READ_SCOPE,
  MORNING_PHOTOS_SQL,
  publicBaseUrl,
  resolveDate,
  extractReadToken,
  buildMorningPhotosPayload,
  parsePositiveInt,
  parseProjectId,
  inferBedroom,
  shouldGroupAsNo1Pair
} = require('./morning-photos');

const wrap = fn => async (req, res) => {
  try {
    await fn(req, res);
  } catch (e) {
    const status = e.status || 500;
    if (status >= 500) console.error('morning-photos-routes error:', e);
    res.status(status).json({ success: false, message: e.message || 'error' });
  }
};

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

async function loadValidReadToken(token) {
  if (!token) throw httpError(401, 'missing read token');
  const r = await pool.query(
    `SELECT id, token, project_id, scope, label, expires_at, revoked_at
     FROM project_read_tokens
     WHERE token = $1`,
    [token]
  );
  if (!r.rows.length) throw httpError(401, 'invalid read token');
  const row = r.rows[0];
  if (row.revoked_at) throw httpError(401, 'read token revoked');
  if (row.expires_at && new Date(row.expires_at) < new Date()) {
    throw httpError(401, 'read token expired');
  }
  if (row.scope !== READ_SCOPE) throw httpError(403, 'token scope not allowed');
  return row;
}

async function loadProject(projectId) {
  const r = await pool.query(
    'SELECT id, name, status FROM projects WHERE id = $1',
    [projectId]
  );
  if (!r.rows.length) throw httpError(404, 'project not found');
  return r.rows[0];
}

async function siblingProjects(project) {
  const r = await pool.query('SELECT id, name, status FROM projects');
  const grouped = r.rows.filter(p => shouldGroupAsNo1Pair(project, p));
  return grouped.length ? grouped : [project];
}

async function listMorningPhotos(project, date, includeSiblings) {
  const projects = includeSiblings ? await siblingProjects(project) : [project];
  const ids = projects.map(p => Number(p.id));
  const bedroomByProjectId = {};
  projects.forEach(p => {
    bedroomByProjectId[String(p.id)] = inferBedroom(p.name);
  });
  const result = await pool.query(MORNING_PHOTOS_SQL, [
    ids,
    date,
    MORNING_CATEGORY
  ]);
  return buildMorningPhotosPayload({
    project,
    date,
    rows: result.rows,
    baseUrl: publicBaseUrl(),
    bedroomByProjectId
  });
}

// GET /api/public/projects/:projectId/morning-photos?date=YYYY-MM-DD
// Auth: Authorization: Bearer <project_read_token>
//    or X-Project-Read-Token
//    or ?token=
router.get('/public/projects/:projectId/morning-photos', wrap(async (req, res) => {
  const tokenRow = await loadValidReadToken(extractReadToken(req));
  const projectId = parseProjectId(req.params.projectId);
  if (Number(tokenRow.project_id) !== projectId) {
    throw httpError(403, 'token does not match project');
  }
  const date = resolveDate(req.query.date);
  const project = await loadProject(projectId);
  res.json(await listMorningPhotos(project, date, false));
}));

// GET /api/public/morning-photos?date=YYYY-MM-DD
// 项目 id 取自 token，官网可以只配一个 token。
router.get('/public/morning-photos', wrap(async (req, res) => {
  const tokenRow = await loadValidReadToken(extractReadToken(req));
  const date = resolveDate(req.query.date);
  const project = await loadProject(tokenRow.project_id);
  res.json(await listMorningPhotos(project, date, true));
}));

// POST /api/projects/:projectId/read-tokens
// 管理员签发项目级只读 token。默认不过期（给官网每天拉）。
router.post(
  '/projects/:projectId/read-tokens',
  authenticate,
  requirePermission('manage_projects'),
  requireProjectAccess(),
  wrap(async (req, res) => {
    const projectId = parseProjectId(req.params.projectId);
    const scope = (req.body && req.body.scope) || READ_SCOPE;
    if (scope !== READ_SCOPE) throw httpError(400, 'unsupported scope');
    const label = (req.body && req.body.label) ? String(req.body.label).slice(0, 100) : 'mira-website';
    let expiresAt = null;
    const days = req.body && req.body.expires_in_days;
    if (days != null && days !== '' && Number(days) > 0) {
      expiresAt = new Date(Date.now() + Number(days) * 24 * 60 * 60 * 1000);
    }
    const token = crypto.randomBytes(32).toString('hex');
    const result = await pool.query(
      `INSERT INTO project_read_tokens (token, project_id, scope, label, created_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, project_id, scope, label, created_at, expires_at`,
      [token, projectId, scope, label, req.user.id, expiresAt]
    );
    const row = result.rows[0];
    await logActivity(null, req.user.id, 'create_read_token', 'project_read_tokens', row.id, {
      project_id: projectId, scope, label
    });
    res.json({
      success: true,
      data: {
        id: row.id,
        token,
        project_id: row.project_id,
        scope: row.scope,
        label: row.label,
        created_at: row.created_at,
        expires_at: row.expires_at,
        note: 'Store this token on the public website. It is shown only once in full.'
      }
    });
  })
);

// GET /api/projects/:projectId/read-tokens — 列表不回完整 token
router.get(
  '/projects/:projectId/read-tokens',
  authenticate,
  requirePermission('manage_projects'),
  requireProjectAccess(),
  wrap(async (req, res) => {
    const projectId = parseProjectId(req.params.projectId);
    const result = await pool.query(
      `SELECT id, project_id, scope, label, created_at, expires_at, revoked_at,
              left(token, 8) AS token_prefix
       FROM project_read_tokens
       WHERE project_id = $1
       ORDER BY created_at DESC`,
      [projectId]
    );
    res.json({ success: true, data: result.rows });
  })
);

// DELETE /api/projects/:projectId/read-tokens/:tokenId — 吊销
router.delete(
  '/projects/:projectId/read-tokens/:tokenId',
  authenticate,
  requirePermission('manage_projects'),
  requireProjectAccess(),
  wrap(async (req, res) => {
    const projectId = parseProjectId(req.params.projectId);
    const tokenId = parsePositiveInt(req.params.tokenId, 'token id');
    const result = await pool.query(
      `UPDATE project_read_tokens
       SET revoked_at = NOW()
       WHERE id = $1 AND project_id = $2 AND revoked_at IS NULL
       RETURNING id`,
      [tokenId, projectId]
    );
    if (!result.rows.length) throw httpError(404, 'token not found');
    await logActivity(null, req.user.id, 'revoke_read_token', 'project_read_tokens', tokenId, {
      project_id: projectId
    });
    res.json({ success: true });
  })
);

module.exports = router;
