const request = require('supertest');
const { sequelize } = require('../src/config/database');
const { Area, FireEvent } = require('../src/models');
const app = require('../src/app');

// Parser CSV minimale (RFC 4180) usato solo nei test: gestisce campi quotati,
// virgolette raddoppiate e newline interne, così possiamo verificare il
// contenuto senza aggiungere dipendenze.
const parseCsv = (csv) => {
  const text = csv.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
    } else if (char !== '\r') {
      field += char;
    }
  }
  if (row.length > 0 || field !== '') {
    row.push(field);
    rows.push(row);
  }
  return rows;
};

const toObjects = (rows) => {
  const [header, ...data] = rows;
  return data.map((row) => Object.fromEntries(header.map((name, index) => [name, row[index]])));
};

describe('GET /api/fire-events/export.csv', () => {
  let area;

  beforeAll(async () => {
    await sequelize.sync({ force: true });
    area = await Area.create({
      name: 'Zona Export',
      location: { latitude: 37.0, longitude: 15.0 },
      riskLevel: 'high',
    });
  });

  afterAll(async () => {
    await sequelize.close();
  });

  beforeEach(async () => {
    await FireEvent.destroy({ where: {} });
  });

  test('200 + header HTTP, BOM e header CSV anche con 0 record', async () => {
    const res = await request(app).get('/api/fire-events/export.csv');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toMatch(
      /^attachment; filename="fire-events-\d{4}-\d{2}-\d{2}\.csv"$/,
    );

    const today = new Date().toISOString().slice(0, 10);
    expect(res.headers['content-disposition']).toContain(`fire-events-${today}.csv`);

    // BOM UTF-8 in testa (Excel).
    expect(res.text.charCodeAt(0)).toBe(0xfeff);

    const rows = parseCsv(res.text);
    expect(rows).toHaveLength(1); // solo header, nessun record
    expect(rows[0]).toEqual(
      expect.arrayContaining([
        'id',
        'areaId',
        'location',
        'latitude',
        'longitude',
        'startTime',
        'endTime',
        'severity',
        'description',
        'status',
        'detectedAt',
        'detectedBySensorId',
      ]),
    );
  });

  test('esporta i due incendi con i valori attesi, dal più recente (detectedAt, poi id DESC)', async () => {
    const first = await FireEvent.create({
      areaId: area.id,
      location: 'Cresta nord Etna',
      latitude: 37.75,
      longitude: 15.01,
      startTime: new Date('2026-01-02T03:04:05.000Z'),
      severity: 'high',
      status: 'in_progress',
      description: 'Fronte principale',
    });
    const second = await FireEvent.create({
      areaId: area.id,
      location: 'Versante sud',
      latitude: 37.6,
      longitude: 15.2,
      startTime: new Date('2026-01-03T06:07:08.000Z'),
      severity: 'medium',
      status: 'detected',
    });

    const res = await request(app).get('/api/fire-events/export.csv');
    expect(res.status).toBe(200);

    const rows = parseCsv(res.text);
    expect(rows).toHaveLength(3); // header + 2 incendi
    const records = toObjects(rows);

    // Ordinamento detectedAt DESC (id come tie-breaker): l'incendio creato per
    // ultimo compare per primo.
    expect(records[0].id).toBe(String(second.id));
    expect(records[1].id).toBe(String(first.id));

    expect(records[1]).toMatchObject({
      areaId: String(area.id),
      location: 'Cresta nord Etna',
      latitude: '37.75',
      longitude: '15.01',
      severity: 'high',
      status: 'in_progress',
      description: 'Fronte principale',
    });
    expect(records[1].startTime).toBe('2026-01-02T03:04:05.000Z');
    expect(records[1].detectedAt).not.toBe('');
  });

  test('escaping RFC 4180: virgole, virgolette doppie e newline', async () => {
    await FireEvent.create({
      areaId: area.id,
      location: 'Bosco "Alto", Nord',
      latitude: 37.1,
      longitude: 15.2,
      startTime: new Date('2026-02-03T04:05:06.000Z'),
      severity: 'medium',
      status: 'detected',
      description: 'Fronte "caldo",\nseconda linea',
    });

    const res = await request(app).get('/api/fire-events/export.csv');
    expect(res.status).toBe(200);

    // Forma grezza: campo quotato e virgolette interne raddoppiate.
    expect(res.text).toContain('"Bosco ""Alto"", Nord"');
    expect(res.text).toContain('"Fronte ""caldo"",\nseconda linea"');

    const [record] = toObjects(parseCsv(res.text));
    expect(record.location).toBe('Bosco "Alto", Nord');
    expect(record.description).toBe('Fronte "caldo",\nseconda linea');
  });

  test('neutralizza la CSV formula injection nei campi testuali', async () => {
    await FireEvent.create({
      areaId: area.id,
      location: '=HYPERLINK("http://evil.example")',
      startTime: new Date('2026-04-05T06:07:08.000Z'),
      severity: 'high',
      status: 'detected',
      description: '+SUM(1,1)',
    });

    const res = await request(app).get('/api/fire-events/export.csv');
    expect(res.status).toBe(200);

    const [record] = toObjects(parseCsv(res.text));
    // L'apostrofo iniziale fa trattare la cella come testo, non come formula.
    expect(record.location).toBe('\'=HYPERLINK("http://evil.example")');
    expect(record.description).toBe("'+SUM(1,1)");
  });

  test('campi null -> celle vuote, nessun crash', async () => {
    const fire = await FireEvent.create({
      areaId: area.id,
      location: 'Solo campi obbligatori',
      startTime: new Date('2026-03-04T05:06:07.000Z'),
      severity: 'low',
      status: 'detected',
    });

    const res = await request(app).get('/api/fire-events/export.csv');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');

    const [record] = toObjects(parseCsv(res.text));
    expect(record.id).toBe(String(fire.id));
    expect(record.latitude).toBe('');
    expect(record.longitude).toBe('');
    expect(record.endTime).toBe('');
    expect(record.description).toBe('');
    expect(record.detectedBySensorId).toBe('');
  });
});
