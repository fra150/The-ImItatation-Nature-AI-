const jwt = require('jsonwebtoken');
const request = require('supertest');
const { sequelize } = require('../src/config/database');
const { jwtSecret } = require('../src/config/environment');
const { RefreshToken, User } = require('../src/models');
const app = require('../src/app');

const sign = claims => jwt.sign(claims, jwtSecret);
const admin = { Authorization: 'Bearer ' + sign({ id: 123, role: 'admin' }) };
const password = 'Test-account-1';
const register = username => request(app).post('/auth/register').send({ username, password });
const login = (username, secret = password) =>
  request(app).post('/auth/login').send({ username, password: secret });
const refresh = session => request(app).post('/auth/refresh').send({ refreshToken: session.refreshToken });
const update = (id, patch) => request(app).put('/api/users/' + id).set(admin).send(patch);

beforeAll(async () => { await sequelize.sync({ force: true }); });
afterAll(() => sequelize.close());

test.each([{ password: 'Test-account-2' }, { role: 'operator' }])(
  'administrative change ends all earlier refresh sessions %#', async patch => {
    const username = patch.role ? 'role_change' : 'reset_password';
    const { body: user } = await register(username).expect(201);
    const { body: first } = await login(username).expect(200);
    const { body: second } = await login(username).expect(200);
    const result = await update(user.id, patch).expect(200);
    expect(result.body).not.toHaveProperty('password');
    const { body: current } = await login(username, patch.password || password).expect(200);
    await refresh(first).expect(401);
    await refresh(second).expect(401);
    await refresh(current).expect(200);
  },
);

test('a failed account change preserves both the old credentials and the session', async () => {
  const { body: user } = await register('rollback').expect(201);
  const { body: session } = await login(user.username).expect(200);
  const failure = jest.spyOn(RefreshToken, 'destroy').mockRejectedValueOnce(new Error('private db info'));
  try {
    const response = await update(user.id, { password: 'different' }).expect(500);
    expect(response.text).not.toContain('private db info');
  } finally {
    failure.mockRestore();
  }
  await login(user.username).expect(200);
  await refresh(session).expect(200);
});

test('same role keeps the session and delete removes it', async () => {
  const { body: user } = await register('removal').expect(201);
  const { body: session } = await login(user.username).expect(200);
  await update(user.id, { role: 'viewer' }).expect(200);
  const { body: rotated } = await refresh(session).expect(200);
  await request(app).delete('/api/users/' + user.id).set(admin).expect(200);
  expect(await RefreshToken.count({ where: { userId: user.id } })).toBe(0);
  await refresh(rotated).expect(401);
});

test.each([
  ['/auth/register', { username: 'secret', password: 'private' }],
  ['/auth/register', { username: 'oversize', password: 'private' + '€'.repeat(22) }],
  ['/auth/login', { username: ['secret'], password: ['private'] }],
  ['/auth/refresh', { refreshToken: ['private'] }],
  ['/api/users', { username: 'secret', password: ['private000'] }],
  ['/api/users', { username: 'secret', password, role: ['admin'] }],
])('rejects malformed credentials without reflecting them %#', async (path, body) => {
  const result = await request(app).post(path).set(admin).send(body).expect(400);
  expect(result.text).not.toContain('private');
});

test('administrative input cannot set identity or creation date and duplicates return conflict', async () => {
  const body = { id: 100, username: 'admin_created', password, createdAt: '2000-01-01' };
  const created = await request(app).post('/api/users').set(admin).send(body).expect(201);
  expect(created.body.id).not.toBe(100);
  expect(created.body.createdAt).not.toContain('2000-01-01');
  expect(created.body.role).toBe('viewer');
  await request(app).post('/api/users').set(admin).send(body).expect(409);
  await update('invalid', { role: 'viewer' }).expect(400);
  expect(await User.count({ where: { username: body.username } })).toBe(1);
});

test('protected requests require Bearer, a valid user ID and a known role', async () => {
  for (const header of [admin.Authorization.replace('Bearer', 'Basic'), admin.Authorization + ' junk',
    'Bearer ' + sign({ role: 'admin' }), 'Bearer ' + sign({ id: 1, role: 'unknown' })]) {
    await request(app).get('/api/users').set('Authorization', header).expect(401);
  }
  await request(app).get('/api/users').set('Authorization', admin.Authorization.replace('Bearer', 'bearer')).expect(200);
});

test('two simultaneous renewals consume a refresh token at most once', async () => {
  const { body: user } = await register('parallel').expect(201);
  const { body: session } = await login(user.username).expect(200);
  const results = await Promise.all([refresh(session), refresh(session)]);
  expect(results.map(r => r.status).sort()).toEqual([200, 401]);
  await refresh(results.find(r => r.status === 200).body).expect(401);
});
