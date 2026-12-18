// 晨检只读 API 的纯逻辑测试（不需要数据库或已启动的 API）。
// 运行：cd backend && node scripts/test-morning-photos.js
const assert = require('assert');
const {
  MORNING_CATEGORY,
  READ_SCOPE,
  TIMEZONE,
  MORNING_PHOTOS_SQL,
  absolutePhotoUrl,
  resolveDate,
  extractReadToken,
  shapeMorningPhoto,
  buildMorningPhotosPayload,
  parseProjectId,
  inferBedroom,
  isMiraNo1,
  shouldGroupAsNo1Pair,
  tagWorkItem
} = require('../src/morning-photos');
const { todayInBangkok } = require('../src/work-calendar');

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log('通过：' + name); };

t('早上定义是 photo_category=morning，不是时钟窗口', () => {
  assert.strictEqual(MORNING_CATEGORY, 'morning');
  assert.strictEqual(READ_SCOPE, 'morning_photos');
  assert.strictEqual(TIMEZONE, 'Asia/Bangkok');
  assert.ok(MORNING_PHOTOS_SQL.includes('ANY($1::int[])'));
  assert.ok(MORNING_PHOTOS_SQL.includes("LOWER(TRIM(ph.photo_category)) = $3"));
  assert.ok(!/05:00|10:00/.test(MORNING_PHOTOS_SQL));
});

t('缺 date 时用曼谷当天', () => {
  assert.strictEqual(resolveDate(null), todayInBangkok());
  assert.strictEqual(resolveDate(''), todayInBangkok());
});

t('合法日期原样返回', () => {
  assert.strictEqual(resolveDate('2026-12-18'), '2026-12-18');
});

t('非法日期格式 400', () => {
  try { resolveDate('18/12/2026'); assert.fail('should throw'); }
  catch (e) { assert.strictEqual(e.status, 400); }
  try { resolveDate('2026-13-01'); assert.fail('should throw'); }
  catch (e) { assert.strictEqual(e.status, 400); }
  try { resolveDate('2026-02-30'); assert.fail('should throw'); }
  catch (e) { assert.strictEqual(e.status, 400); }
});

t('相对 /uploads 路径拼成可在浏览器打开的绝对 URL', () => {
  assert.strictEqual(
    absolutePhotoUrl('/uploads/a.jpg', 'https://winaii.com'),
    'https://winaii.com/uploads/a.jpg'
  );
  assert.strictEqual(
    absolutePhotoUrl('uploads/a.jpg', 'https://winaii.com/'),
    'https://winaii.com/uploads/a.jpg'
  );
  assert.strictEqual(
    absolutePhotoUrl('https://cdn.example/x.jpg', 'https://winaii.com'),
    'https://cdn.example/x.jpg'
  );
  assert.strictEqual(absolutePhotoUrl(null, 'https://winaii.com'), null);
});

t('只读 token 从 Bearer / 自定义头 / query 读取，不把 JWT 当业务字段', () => {
  assert.strictEqual(extractReadToken({ headers: { authorization: 'Bearer abc' }, query: {} }), 'abc');
  assert.strictEqual(extractReadToken({ headers: { 'x-project-read-token': 'xyz' }, query: {} }), 'xyz');
  assert.strictEqual(extractReadToken({ headers: {}, query: { token: 'q' } }), 'q');
  assert.strictEqual(extractReadToken({ headers: {}, query: {} }), '');
});

t('无工序照片 process 为 null，有楼层则带上', () => {
  const plain = shapeMorningPhoto({
    id: 1,
    photo_url: '/uploads/m.jpg',
    upload_time: '2026-12-18T01:15:00.000Z',
    report_date: '2026-12-18',
    photo_category: 'morning',
    work_item_name: null,
    floor_no: null
  }, 'https://winaii.com');
  assert.strictEqual(plain.url, 'https://winaii.com/uploads/m.jpg');
  assert.strictEqual(plain.process, null);
  assert.strictEqual(plain.floor_no, null);
  assert.strictEqual(plain.taken_at, '2026-12-18T01:15:00.000Z');

  const withProc = shapeMorningPhoto({
    id: 2,
    photo_url: '/uploads/n.jpg',
    upload_time: new Date('2026-12-18T02:00:00.000Z'),
    report_date: '2026-12-18',
    photo_category: 'morning',
    work_item_name: 'C01 绑扎钢筋',
    master_code: 'C01',
    process_code: 'C01@2',
    process_name: { zh: '绑扎钢筋', th: 'ผูกเหล็ก' },
    floor_no: 2
  }, 'https://winaii.com');
  assert.strictEqual(withProc.work_item, 'C01 绑扎钢筋');
  assert.strictEqual(withProc.floor_no, 2);
  assert.strictEqual(withProc.process.code, 'C01');
  assert.strictEqual(withProc.process.floor_no, 2);
  assert.strictEqual(withProc.process.name.zh, '绑扎钢筋');
});

t('无照片返回空列表，success 仍为 true', () => {
  const payload = buildMorningPhotosPayload({
    project: { id: 10, name: { zh: 'Mira Villa', th: 'มิรา' }, status: 'active' },
    date: '2026-12-18',
    rows: [],
    baseUrl: 'https://winaii.com'
  });
  assert.strictEqual(payload.success, true);
  assert.deepStrictEqual(payload.photos, []);
  assert.strictEqual(payload.count, 0);
  assert.strictEqual(payload.project.id, 10);
  assert.strictEqual(payload.date, '2026-12-18');
  assert.strictEqual(payload.morning.value, 'morning');
});

t('项目 id 必须是正整数', () => {
  assert.strictEqual(parseProjectId('10'), 10);
  try { parseProjectId('abc'); assert.fail('should throw'); }
  catch (e) { assert.strictEqual(e.status, 400); }
  try { parseProjectId('0'); assert.fail('should throw'); }
  catch (e) { assert.strictEqual(e.status, 400); }
});

t('3-room pool mira NO.1 是 3 卧室，2-room 是 2 卧室', () => {
  assert.strictEqual(inferBedroom({ zh: '3-room pool', th: 'mira NO.1' }), 3);
  assert.strictEqual(inferBedroom({ zh: '2-room', th: 'MIRA NO.1' }), 2);
  assert.strictEqual(inferBedroom({ zh: 'MIRA  Garden 2room', th: 'MIRA  Garden' }), 2);
  assert.strictEqual(isMiraNo1({ zh: '2-room', th: 'MIRA NO.1' }), true);
  assert.strictEqual(isMiraNo1({ zh: '3-room pool', th: 'mira NO.1' }), true);
  assert.strictEqual(isMiraNo1({ zh: 'MIRA  Garden 2room', th: 'MIRA  Garden' }), false);
  const two = { id: 10, name: { zh: '2-room', th: 'MIRA NO.1' } };
  const three = { id: 24, name: { zh: '3-room pool', th: 'mira NO.1' } };
  const garden = { id: 25, name: { zh: 'MIRA  Garden 2room', th: 'MIRA  Garden' } };
  assert.strictEqual(shouldGroupAsNo1Pair(two, three), true);
  assert.strictEqual(shouldGroupAsNo1Pair(two, garden), false);
  assert.strictEqual(tagWorkItem(null, 3), '3BR');
  assert.ok(tagWorkItem('绑扎钢筋', 3).startsWith('3BR'));
});

t('3 室项目照片带 bedroom=3 和 3BR，不会进未分类默认 2 室', () => {
  const payload = buildMorningPhotosPayload({
    project: { id: 10, name: { zh: '2-room', th: 'MIRA NO.1' }, status: 'active' },
    date: '2026-12-18',
    rows: [
      { id: 1, project_id: 10, photo_url: '/uploads/a.jpg', upload_time: '2026-12-18T01:00:00.000Z', report_date: '2026-12-18', photo_category: 'morning' },
      { id: 2, project_id: 24, photo_url: '/uploads/b.jpg', upload_time: '2026-12-18T01:10:00.000Z', report_date: '2026-12-18', photo_category: 'morning' }
    ],
    baseUrl: 'https://winaii.com',
    bedroomByProjectId: { 10: 2, 24: 3 }
  });
  assert.strictEqual(payload.photos[0].bedroom, 2);
  assert.strictEqual(payload.photos[1].bedroom, 3);
  assert.ok(payload.photos[1].work_item.includes('3BR'));
  assert.strictEqual(payload.bedrooms[2], 1);
  assert.strictEqual(payload.bedrooms[3], 1);
  assert.strictEqual(payload.project.bedroom, 2);
});

console.log('\n全部通过：' + passed);
