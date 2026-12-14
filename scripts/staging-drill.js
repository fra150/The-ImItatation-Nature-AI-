'use strict';

// Prova end-to-end delle immagini di produzione su dati effimeri.
const {execFileSync} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');

const {verifyReconnect} = require('./tls-drill');
const origin = 'https://127.0.0.1:18443';
const secret = () => randomBytes(32).toString('hex');
const project = 'nature-stage-' + secret().slice(0,12);
const gitSSL = path.join(process.env.ProgramFiles || 'C:/Program Files','Git/usr/bin/openssl.exe');

async function drill() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'nature-stage-'));
  const env = {
    ...process.env, COMPOSE_DISABLE_ENV_FILE:'1', COMPOSE_PROFILES:'ui',
    POSTGRES_USER:'stage', POSTGRES_DB:'stage', POSTGRES_PASSWORD:secret(),
    JWT_SECRET:secret(), DB_SSL:'false', DRILL_TLS_DIR:dir,
    AUTH_COOKIE_DOMAIN:'', AUTH_COOKIE_PATH:'/auth', AUTH_COOKIE_NAME:'refresh_token',
    CSRF_COOKIE_NAME:'csrf_token', CSRF_HEADER_NAME:'X-CSRF-Token',
  };
  function compose(...args) {
    execFileSync('docker',['compose','-p',project,'-f','docker-compose.yml','-f','docker/staging.yml',...args],{
      env,cwd:path.resolve(__dirname,'..'),stdio:['ignore','ignore','inherit'],windowsHide:true,
    });
  }
  console.log(project);
  try {
    execFileSync(process.env.OPENSSL_BIN || (fs.existsSync(gitSSL)?gitSSL:'openssl'),[
      'req','-x509','-newkey','rsa:2048','-sha256','-nodes','-days','1',
      '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1',
      '-keyout','key.pem','-out','cert.pem',
    ],{cwd:dir,stdio:'ignore',timeout:15000});
    const ca = fs.readFileSync(path.join(dir,'cert.pem'));
    compose('up','--build','--wait','--wait-timeout','120');
    const redirect=await fetch('http://127.0.0.1:18080/login?probe=1',{redirect:'manual',signal:AbortSignal.timeout(6000)});
    assert.equal(redirect.status,308);
    assert.equal(redirect.headers.get('location'),origin+'/login?probe=1');
    async function check(route,body,headers={}) {
      return new Promise((resolve,reject)=>{
        const req=https.request(origin+route,{
          method:body?'POST':'GET',ca,agent:false,signal:AbortSignal.timeout(8000),
          headers:{origin,'content-type':'application/json',...headers},
        }, res=>{
          let text='';
          res.setEncoding('utf8');
          res.on('data',chunk=>{text+=chunk;});
          res.on('error',reject);
          res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,text}));
        });
        req.on('error',reject);
        req.end(body?JSON.stringify(body):undefined);
      });
    }
    const spa=await check('/ops');
    assert.equal(spa.status,200);
    assert.match(spa.text,/id="root"/);
    const bundle=spa.text.match(/src="(\/assets\/[^"]+\.js)"/);
    assert.ok(bundle);
    assert.ok((await check(bundle[1])).text.includes(origin),'Endpoint UI non allineato al gateway');
    for (const route of ['/health/live','/health/ready']) {
      const probe=await check(route);
      assert.equal(probe.status,200);
      assert.equal(JSON.parse(probe.text).status,'ok');
      assert.ok(probe.headers['strict-transport-security']);
    }
    const user={username:'stage_viewer',password:secret()};
    assert.equal((await check('/auth/register',user)).status,201);
    const login=await check('/auth/login',user);
    assert.equal(login.status,200);
    function cookies(response) {
      const lines=response.headers['set-cookie'];
      assert.ok(lines.some(x=>x.startsWith('refresh_token=') && x.includes('HttpOnly') && x.includes('Secure')));
      return { cookie:lines.map(x=>x.split(';')[0]).join('; '),'X-CSRF-Token':JSON.parse(response.text).csrfToken };
    }
    const session=cookies(login);
    assert.equal((await check('/auth/refresh',{},{cookie:session.cookie})).status,403);
    const refresh=await check('/auth/refresh',{},session);
    assert.equal(refresh.status,200);
    const rotated=cookies(refresh);
    const refreshValue = session => session.cookie.split('; ').find(x=>x.startsWith('refresh_token='));
    assert.ok(refreshValue(rotated)!==refreshValue(session));
    assert.ok(rotated['X-CSRF-Token']!==session['X-CSRF-Token']);
    await verifyReconnect(origin, ca, JSON.parse(refresh.text).token);
    assert.equal((await check('/auth/logout',{},rotated)).status,200);
    assert.equal((await check('/auth/refresh',{},rotated)).status,401);
    console.log('OK gateway TLS, 308, SPA, endpoint, HSTS, probe, PostgreSQL, login, CSRF, refresh e logout');
  } finally {
    try {compose('down','--volumes','--rmi','local');}
    finally {fs.rmSync(dir,{recursive:true,force:true});}
  }
}
drill().catch(err=>{console.error(err.message);process.exitCode=1;});
