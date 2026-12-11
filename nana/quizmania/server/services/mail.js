'use strict';
// Sends email through SMTP when SMTP_HOST is configured. Otherwise each message is written to
// the outbox folder as an .eml file so verification and reset links still work in development.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const tls = require('node:tls');
const crypto = require('node:crypto');
const config = require('../config');
const log = require('../log');

function addressOf(from) { const m = /<([^>]+)>/.exec(from); return (m ? m[1] : from).trim(); }
function header(s) { return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`; }

function buildMessage({ to, subject, text }) {
  const body = Buffer.from(text, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  return [
    `From: ${config.smtp.from}`, `To: ${to}`, `Subject: ${header(subject)}`,
    `Date: ${new Date().toUTCString()}`, `Message-ID: <${crypto.randomUUID()}@quizmania>`,
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', body, '',
  ].join('\r\n');
}

// Minimal SMTP client: EHLO, optional STARTTLS, AUTH LOGIN, MAIL/RCPT/DATA.
function smtpSend(opts, from, to, message) {
  return new Promise((resolve, reject) => {
    let socket = opts.secure === 'tls'
      ? tls.connect({ host: opts.host, port: opts.port, servername: opts.host })
      : net.connect({ host: opts.host, port: opts.port });
    socket.setTimeout(20000);
    let buffer = '';
    let waiter = null;
    const fail = (e) => { try { socket.destroy(); } catch { /* ignore */ } reject(e); };
    const onData = (d) => {
      buffer += d.toString('utf8');
      const lines = buffer.split('\r\n');
      for (let i = 0; i < lines.length - 1; i++) {
        if (/^\d{3} /.test(lines[i])) {
          const code = Number(lines[i].slice(0, 3));
          const text = lines.slice(0, i + 1).join('\n');
          buffer = lines.slice(i + 1).join('\r\n');
          const w = waiter; waiter = null;
          if (w) w(code, text);
          return;
        }
      }
    };
    const attach = (s) => { s.on('data', onData); s.on('error', fail); s.on('timeout', () => fail(new Error('SMTP timeout'))); };
    attach(socket);
    const expect = (ok) => new Promise((res, rej) => { waiter = (code, text) => (ok.includes(code) ? res(text) : rej(new Error(`SMTP ${code}: ${text.slice(0, 200)}`))); });
    const cmd = (line, ok) => { const p = expect(ok); socket.write(line + '\r\n'); return p; };
    (async () => {
      await expect([220]);
      let ehlo = await cmd('EHLO quizmania', [250]);
      if (opts.secure === 'starttls') {
        if (!/STARTTLS/i.test(ehlo)) throw new Error('SMTP server does not offer STARTTLS');
        await cmd('STARTTLS', [220]);
        socket.removeListener('data', onData);
        socket = tls.connect({ socket, servername: opts.host });
        attach(socket);
        await new Promise((res, rej) => { socket.once('secureConnect', res); socket.once('error', rej); });
        ehlo = await cmd('EHLO quizmania', [250]);
      }
      if (opts.user) {
        await cmd('AUTH LOGIN', [334]);
        await cmd(Buffer.from(opts.user).toString('base64'), [334]);
        await cmd(Buffer.from(opts.pass).toString('base64'), [235]);
      }
      await cmd(`MAIL FROM:<${from}>`, [250]);
      await cmd(`RCPT TO:<${to}>`, [250, 251]);
      await cmd('DATA', [354]);
      await cmd(message.replace(/\r\n\./g, '\r\n..') + '\r\n.', [250]);
      try { await cmd('QUIT', [221]); } catch { /* server may close early */ }
      socket.end();
      resolve();
    })().catch(fail);
  });
}

async function send({ to, subject, text }) {
  if (!/^[^\s<>\r\n]+@[^\s<>\r\n]+$/.test(to)) throw new Error('invalid recipient');
  const message = buildMessage({ to, subject, text });
  if (!config.smtp.host) {
    fs.mkdirSync(config.outboxDir, { recursive: true });
    const file = path.join(config.outboxDir, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.eml`);
    fs.writeFileSync(file, message);
    log.info('email_written_to_outbox', { to, subject, file });
    if (config.env === 'development') process.stdout.write(`\n--- Email to ${to}: ${subject}\n${text}\n---\n`);
    return { delivered: false, outbox: file };
  }
  await smtpSend(config.smtp, addressOf(config.smtp.from), to, message);
  return { delivered: true };
}

module.exports = { send, smtpSend, buildMessage };
